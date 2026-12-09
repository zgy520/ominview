import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { copySnapshot, saveSnapshot } from './exportActions';
import {
  computeAutoTrimRect,
  normalizeRect,
  resolveSnapshotTextVisual,
  SNAPSHOT_COLORS,
  SNAPSHOT_SIZES,
  SNAPSHOT_TEXT_FONT_FAMILY,
  SNAPSHOT_TEXT_LINE_HEIGHT,
  type SnapshotAnnotation,
  type SnapshotCapture,
  type SnapshotPoint,
  type SnapshotRect,
  type SnapshotTool,
} from './snapshotCanvas';

/**
 * The annotation tools and toolbar that predate the capture UI rebuild. They work on a
 * selection owned by `SnapshotStudio` and are due to be replaced by the new tool set.
 *
 * Lengths in here are logical pixels of the selection's monitor; `scale` converts to frame
 * pixels. The host renders this component inside a box scaled by that same factor.
 */

interface DragAction {
  kind: 'draw-annotation' | 'move-text' | 'move-editing-text';
  startX: number;
  startY: number;
  textId?: string;
  originTextX?: number;
  originTextY?: number;
  hasMoved?: boolean;
}

interface EditingTextState {
  /** `null` when creating a new text annotation, or existing annotation id when re-editing in place */
  id: string | null;
  x: number;
  y: number;
  text: string;
  color: string;
  sizeIdx: number;
  background: boolean;
}

/** A pixelated region of the frozen frame, in frame pixels. */
export interface MosaicRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  blockSize: number;
}

export interface LegacyAnnotatorHandle {
  /** Offers a key press to the tools; `true` when it was theirs and is dealt with. */
  handleKeyDown: (e: KeyboardEvent) => boolean;
  /** Tells the tools about a press outside the selection; `true` when it only ended a text edit. */
  handleOutsidePress: () => boolean;
  copy: () => void;
  save: () => void;
}

export interface LegacyAnnotatorProps {
  capture: SnapshotCapture;
  /** The selected region, in frame pixels. */
  selection: SnapshotRect;
  /** Frame pixels per logical pixel on the selection's monitor. */
  scale: number;
  /** That monitor in logical pixels; the toolbar stays inside it. */
  bounds: { left: number; top: number; right: number; bottom: number };
  /** Logical height kept free right above the selection, where the size label sits. */
  reservedAbove: number;
  /** `false` while the selection itself is being dragged: tools and toolbar step back. */
  interactive: boolean;
  /** CSS cursor of the drawing tools that aim with the cross hairs. */
  aimCursor: string;
  clientToSource: (clientX: number, clientY: number) => SnapshotPoint;
  onToolChange: (tool: SnapshotTool) => void;
  /** A press inside the selection while no drawing tool is active. */
  onMoveRequest: (e: React.PointerEvent<HTMLDivElement>) => void;
  onMosaicChange: (regions: MosaicRegion[]) => void;
  onSelectionChange: (rect: SnapshotRect) => void;
  onClose: () => void;
  onCopied: () => void;
  onSaved: () => void;
  onError?: () => void;
}

let annotationSeq = 0;
function nextAnnId(): string {
  annotationSeq += 1;
  return `ann-${annotationSeq}`;
}

function buildArrowHeadPoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  strokeWidth: number,
): { shaftEndX: number; shaftEndY: number; polygon: string } | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) return null;
  const angle = Math.atan2(dy, dx);
  const headLen = Math.max(12, strokeWidth * 3.8);
  const spread = Math.PI / 6.5;
  const p1x = x2 - headLen * Math.cos(angle - spread);
  const p1y = y2 - headLen * Math.sin(angle - spread);
  const p2x = x2 - headLen * Math.cos(angle + spread);
  const p2y = y2 - headLen * Math.sin(angle + spread);
  return {
    shaftEndX: x2 - Math.cos(angle) * (headLen * 0.72),
    shaftEndY: y2 - Math.sin(angle) * (headLen * 0.72),
    polygon: `${x2},${y2} ${p1x},${p1y} ${p2x},${p2y}`,
  };
}

function buildTextShadowHalo(haloColor: string | null): string | undefined {
  if (!haloColor) return undefined;
  return [
    `-1px -1px 0 ${haloColor}`,
    `1px -1px 0 ${haloColor}`,
    `-1px 1px 0 ${haloColor}`,
    `1px 1px 0 ${haloColor}`,
    `0 1px 3px ${haloColor}`,
  ].join(', ');
}

function findClosestSizeIdx(fontSizePx: number, scale: number): number {
  const cssFont = fontSizePx / Math.max(1, scale);
  let bestIdx = 1;
  let bestDist = Infinity;
  SNAPSHOT_SIZES.forEach((s, idx) => {
    const dist = Math.abs(s.font - cssFont);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = idx;
    }
  });
  return bestIdx;
}

export const LegacyAnnotator = forwardRef<LegacyAnnotatorHandle, LegacyAnnotatorProps>(
  function LegacyAnnotator(
    {
      capture,
      selection,
      scale,
      bounds,
      reservedAbove,
      interactive,
      aimCursor,
      clientToSource,
      onToolChange,
      onMoveRequest,
      onMosaicChange,
      onSelectionChange,
      onClose,
      onCopied,
      onSaved,
      onError,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const textInputRef = useRef<HTMLTextAreaElement | null>(null);

    const [tool, setTool] = useState<SnapshotTool>('select');
    const [colorIdx, setColorIdx] = useState<number>(0);
    const [sizeIdx, setSizeIdx] = useState<number>(1);
    const [textBgEnabled, setTextBgEnabled] = useState<boolean>(false);
    const [annotations, setAnnotations] = useState<SnapshotAnnotation[]>([]);
    const [redoStack, setRedoStack] = useState<SnapshotAnnotation[][]>([]);
    const [history, setHistory] = useState<SnapshotAnnotation[][]>([]);
    const [draftAnn, setDraftAnn] = useState<SnapshotAnnotation | null>(null);
    const [editingText, setEditingText] = useState<EditingTextState | null>(null);
    const [selectedTextId, setSelectedTextId] = useState<string | null>(null);
    const [busyExport, setBusyExport] = useState<boolean>(false);

    const dragRef = useRef<DragAction | null>(null);
    const draftAnnRef = useRef<SnapshotAnnotation | null>(null);

    const viewportW = capture.width / scale;
    const viewportH = capture.height / scale;

    const onToolChangeRef = useRef(onToolChange);
    onToolChangeRef.current = onToolChange;
    useEffect(() => {
      onToolChangeRef.current(tool);
    }, [tool]);

    // The host paints the frozen frame; it needs to know which parts are pixelated.
    const onMosaicChangeRef = useRef(onMosaicChange);
    onMosaicChangeRef.current = onMosaicChange;
    useEffect(() => {
      const regions: MosaicRegion[] = [];
      for (const ann of annotations) {
        if (ann.kind === 'mosaic') {
          regions.push({ x: ann.x, y: ann.y, w: ann.w, h: ann.h, blockSize: ann.blockSize });
        }
      }
      onMosaicChangeRef.current(regions);
    }, [annotations]);

    const focusTextEditor = useCallback((moveCaretToEnd = false) => {
      const apply = () => {
        const el = textInputRef.current;
        if (!el) return;
        el.focus();
        if (moveCaretToEnd) {
          const len = el.value.length;
          try {
            el.setSelectionRange(len, len);
          } catch {
            // Ignore selection error in unsupported environments
          }
        }
      };
      apply();
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(apply);
      }
    }, []);

    const isEditingOpen = editingText !== null;
    const editingKey = editingText
      ? `${editingText.id ?? 'new'}:${editingText.x}:${editingText.y}`
      : '';
    useEffect(() => {
      if (isEditingOpen) {
        focusTextEditor(Boolean(editingText?.id));
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isEditingOpen, editingKey]);

    const commitAnnotationsMutation = useCallback(
      (updater: (prev: SnapshotAnnotation[]) => SnapshotAnnotation[]) => {
        setAnnotations((prev) => {
          const next = updater(prev);
          if (next === prev) return prev;
          setHistory((h) => [...h, prev]);
          setRedoStack([]);
          return next;
        });
      },
      [],
    );

    const pushAnnotation = useCallback(
      (next: SnapshotAnnotation) => {
        commitAnnotationsMutation((prev) => [...prev, next]);
      },
      [commitAnnotationsMutation],
    );

    const buildTextAnnotationFromEdit = useCallback(
      (draft: EditingTextState): Extract<SnapshotAnnotation, { kind: 'text' }> => {
        const sizePreset = SNAPSHOT_SIZES[draft.sizeIdx] ?? SNAPSHOT_SIZES[1];
        return {
          id: draft.id ?? nextAnnId(),
          kind: 'text',
          x: draft.x,
          y: draft.y,
          text: draft.text.trim(),
          color: draft.color,
          fontSize: Math.round(sizePreset.font * Math.max(1, scale)),
          background: draft.background,
        };
      },
      [scale],
    );

    const commitEditingText = useCallback(() => {
      if (!editingText) return;
      const trimmed = editingText.text.trim();
      if (editingText.id) {
        if (trimmed.length === 0) {
          // Clearing all text during re-edit removes the annotation cleanly
          commitAnnotationsMutation((prev) => prev.filter((a) => a.id !== editingText.id));
          setSelectedTextId(null);
        } else {
          const updated = buildTextAnnotationFromEdit(editingText);
          commitAnnotationsMutation((prev) =>
            prev.map((a) => (a.id === editingText.id ? updated : a)),
          );
          setSelectedTextId(updated.id);
        }
      } else if (trimmed.length > 0) {
        const created = buildTextAnnotationFromEdit(editingText);
        pushAnnotation(created);
        setSelectedTextId(created.id);
      }
      setEditingText(null);
    }, [editingText, buildTextAnnotationFromEdit, commitAnnotationsMutation, pushAnnotation]);

    const handleUndo = useCallback(() => {
      if (editingText) {
        setEditingText(null);
        return;
      }
      setSelectedTextId(null);
      setHistory((prevHist) => {
        if (prevHist.length === 0) return prevHist;
        const previous = prevHist[prevHist.length - 1];
        setAnnotations((curr) => {
          setRedoStack((r) => [...r, curr]);
          return previous;
        });
        return prevHist.slice(0, -1);
      });
    }, [editingText]);

    const handleRedo = useCallback(() => {
      setSelectedTextId(null);
      setRedoStack((prevRedo) => {
        if (prevRedo.length === 0) return prevRedo;
        const next = prevRedo[prevRedo.length - 1];
        setAnnotations((curr) => {
          setHistory((h) => [...h, curr]);
          return next;
        });
        return prevRedo.slice(0, -1);
      });
    }, []);

    const handleAutoTrim = useCallback(() => {
      onSelectionChange(
        computeAutoTrimRect(
          capture.rgba,
          capture.width,
          capture.height,
          selection,
          Math.round(6 * Math.max(1, scale)),
        ),
      );
    }, [capture, selection, scale, onSelectionChange]);

    const finalizeAnnotationsForExport = useCallback((): SnapshotAnnotation[] => {
      if (!editingText) return annotations;
      const trimmed = editingText.text.trim();
      if (editingText.id) {
        if (trimmed.length === 0) {
          return annotations.filter((a) => a.id !== editingText.id);
        }
        const updated = buildTextAnnotationFromEdit(editingText);
        return annotations.map((a) => (a.id === editingText.id ? updated : a));
      }
      if (trimmed.length === 0) return annotations;
      return [...annotations, buildTextAnnotationFromEdit(editingText)];
    }, [annotations, editingText, buildTextAnnotationFromEdit]);

    const handleCopyAndDone = useCallback(async () => {
      if (busyExport) return;
      setBusyExport(true);
      const outcome = await copySnapshot(capture, selection, finalizeAnnotationsForExport());
      setBusyExport(false);
      if (outcome === 'done') {
        onCopied();
        onClose();
      } else {
        onError?.();
      }
    }, [capture, selection, busyExport, finalizeAnnotationsForExport, onCopied, onClose, onError]);

    const handleSavePng = useCallback(async () => {
      if (busyExport) return;
      setBusyExport(true);
      const outcome = await saveSnapshot(capture, selection, finalizeAnnotationsForExport());
      setBusyExport(false);
      if (outcome === 'done') {
        onSaved();
        onClose();
      } else if (outcome === 'failed') {
        onError?.();
      }
    }, [capture, selection, busyExport, finalizeAnnotationsForExport, onSaved, onClose, onError]);

    // Apply color / size / background changes live to active editingText OR selected placed text
    const handleSelectColor = useCallback(
      (idx: number) => {
        const nextColor = SNAPSHOT_COLORS[idx] ?? SNAPSHOT_COLORS[0];
        setColorIdx(idx);
        if (editingText) {
          setEditingText((prev) => (prev ? { ...prev, color: nextColor } : null));
          return;
        }
        if (selectedTextId) {
          commitAnnotationsMutation((prev) =>
            prev.map((a) =>
              a.id === selectedTextId && a.kind === 'text' ? { ...a, color: nextColor } : a,
            ),
          );
        }
      },
      [editingText, selectedTextId, commitAnnotationsMutation],
    );

    const handleSelectSize = useCallback(
      (idx: number) => {
        const preset = SNAPSHOT_SIZES[idx] ?? SNAPSHOT_SIZES[1];
        setSizeIdx(idx);
        if (editingText) {
          setEditingText((prev) => (prev ? { ...prev, sizeIdx: idx } : null));
          return;
        }
        if (selectedTextId) {
          const nextFontSize = Math.round(preset.font * Math.max(1, scale));
          commitAnnotationsMutation((prev) =>
            prev.map((a) =>
              a.id === selectedTextId && a.kind === 'text' ? { ...a, fontSize: nextFontSize } : a,
            ),
          );
        }
      },
      [editingText, selectedTextId, scale, commitAnnotationsMutation],
    );

    const handleToggleTextBg = useCallback(() => {
      setTextBgEnabled((prevBg) => {
        const nextBg = !prevBg;
        if (editingText) {
          setEditingText((prev) => (prev ? { ...prev, background: nextBg } : null));
        } else if (selectedTextId) {
          commitAnnotationsMutation((prev) =>
            prev.map((a) =>
              a.id === selectedTextId && a.kind === 'text' ? { ...a, background: nextBg } : a,
            ),
          );
        }
        return nextBg;
      });
    }, [editingText, selectedTextId, commitAnnotationsMutation]);

    const handleKeyDown = (e: KeyboardEvent): boolean => {
      // Never intercept keys while typing inside inline text editor or active IME composition
      if (editingText) {
        if (e.isComposing || e.keyCode === 229) return true;
        if (e.key === 'Escape') {
          e.preventDefault();
          setEditingText(null);
        }
        return true;
      }

      if (e.key === 'Escape') {
        if (!selectedTextId) return false;
        e.preventDefault();
        setSelectedTextId(null);
        return true;
      }

      if (selectedTextId && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        const toDelete = selectedTextId;
        setSelectedTextId(null);
        commitAnnotationsMutation((prev) => prev.filter((a) => a.id !== toDelete));
        return true;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleUndo();
          return true;
        }
        if (lower === 'y' || (lower === 'z' && e.shiftKey)) {
          e.preventDefault();
          handleRedo();
          return true;
        }
        if (lower === 's') {
          e.preventDefault();
          void handleSavePng();
          return true;
        }
        if (lower === 'c') {
          e.preventDefault();
          void handleCopyAndDone();
          return true;
        }
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        void handleCopyAndDone();
        return true;
      }

      if (
        selectedTextId &&
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight')
      ) {
        const step = (e.shiftKey ? 10 : 1) * Math.max(1, scale);
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        e.preventDefault();
        setAnnotations((prev) =>
          prev.map((a) =>
            a.id === selectedTextId && a.kind === 'text'
              ? {
                  ...a,
                  x: Math.max(0, Math.min(capture.width - 16, a.x + dx)),
                  y: Math.max(0, Math.min(capture.height - 16, a.y + dy)),
                }
              : a,
          ),
        );
        return true;
      }
      return false;
    };

    useImperativeHandle(ref, () => ({
      handleKeyDown,
      handleOutsidePress: () => {
        if (editingText) {
          commitEditingText();
          return true;
        }
        if (selectedTextId) setSelectedTextId(null);
        return false;
      },
      copy: () => void handleCopyAndDone(),
      save: () => void handleSavePng(),
    }));

    // Pointer move & pointer up listeners while drawing or moving text
    useEffect(() => {
      const onPointerMove = (e: PointerEvent) => {
        const drag = dragRef.current;
        if (!drag || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
        const pt = clientToSource(e.clientX, e.clientY);

        if (drag.kind === 'move-text' && drag.textId) {
          const dx = pt.x - drag.startX;
          const dy = pt.y - drag.startY;
          if (!drag.hasMoved) {
            if (Math.hypot(dx, dy) < 3 * Math.max(1, scale)) return;
            drag.hasMoved = true;
            setAnnotations((prev) => {
              setHistory((h) => [...h, prev]);
              setRedoStack([]);
              return prev;
            });
          }
          const nx = Math.max(0, Math.min(capture.width - 16, (drag.originTextX ?? 0) + dx));
          const ny = Math.max(0, Math.min(capture.height - 16, (drag.originTextY ?? 0) + dy));
          setAnnotations((prev) =>
            prev.map((a) =>
              a.id === drag.textId && a.kind === 'text' ? { ...a, x: nx, y: ny } : a,
            ),
          );
          return;
        }

        if (drag.kind === 'move-editing-text') {
          const dx = pt.x - drag.startX;
          const dy = pt.y - drag.startY;
          const nx = Math.max(0, Math.min(capture.width - 24, (drag.originTextX ?? 0) + dx));
          const ny = Math.max(0, Math.min(capture.height - 20, (drag.originTextY ?? 0) + dy));
          setEditingText((prev) => (prev ? { ...prev, x: nx, y: ny } : null));
          return;
        }

        if (drag.kind === 'draw-annotation') {
          const prev = draftAnnRef.current;
          if (!prev) return;
          let next: SnapshotAnnotation = prev;
          if (prev.kind === 'rect') {
            const r = normalizeRect(drag.startX, drag.startY, pt.x, pt.y);
            next = { ...prev, ...r };
          } else if (prev.kind === 'mosaic') {
            const r = normalizeRect(drag.startX, drag.startY, pt.x, pt.y);
            next = { ...prev, ...r };
          } else if (prev.kind === 'arrow') {
            next = { ...prev, x2: pt.x, y2: pt.y };
          } else if (prev.kind === 'pen' || prev.kind === 'highlight') {
            const last = prev.points[prev.points.length - 1];
            if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 1.5) return;
            next = { ...prev, points: [...prev.points, pt] };
          }
          draftAnnRef.current = next;
          setDraftAnn(next);
        }
      };

      const onPointerUp = () => {
        const drag = dragRef.current;
        if (!drag) return;
        dragRef.current = null;

        if (drag.kind === 'draw-annotation') {
          const currentDraft = draftAnnRef.current;
          draftAnnRef.current = null;
          setDraftAnn(null);
          if (!currentDraft) return;
          const isValid =
            (currentDraft.kind === 'rect' && (currentDraft.w >= 4 || currentDraft.h >= 4)) ||
            (currentDraft.kind === 'mosaic' && currentDraft.w >= 4 && currentDraft.h >= 4) ||
            (currentDraft.kind === 'arrow' &&
              Math.hypot(currentDraft.x2 - currentDraft.x1, currentDraft.y2 - currentDraft.y1) >=
                6) ||
            ((currentDraft.kind === 'pen' || currentDraft.kind === 'highlight') &&
              currentDraft.points.length >= 2);
          if (isValid) {
            pushAnnotation(currentDraft);
          }
        }
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      return () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
      };
    }, [capture, scale, clientToSource, pushAnnotation]);

    const handleSelectionPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !Number.isFinite(e.clientX)) return;
      e.stopPropagation();

      // Clicking anywhere outside an open text editor commits it cleanly (WeChat / Snipaste / Figma pattern)
      if (editingText) {
        commitEditingText();
        return;
      }

      if (selectedTextId) {
        setSelectedTextId(null);
      }

      if (tool === 'select') {
        onMoveRequest(e);
        return;
      }

      const pt = clientToSource(e.clientX, e.clientY);

      if (tool === 'text') {
        // Prevent browser mousedown focus shift so the new WYSIWYG textarea keeps immediate keyboard focus
        e.preventDefault();
        setEditingText({
          id: null,
          x: pt.x,
          y: pt.y,
          text: '',
          color: SNAPSHOT_COLORS[colorIdx] ?? SNAPSHOT_COLORS[0],
          sizeIdx,
          background: textBgEnabled,
        });
        return;
      }

      const color = SNAPSHOT_COLORS[colorIdx] ?? SNAPSHOT_COLORS[0];
      const sizePreset = SNAPSHOT_SIZES[sizeIdx] ?? SNAPSHOT_SIZES[1];
      const dpiScale = Math.max(1, scale);

      let initialDraft: SnapshotAnnotation | null = null;
      if (tool === 'rect') {
        initialDraft = {
          id: nextAnnId(),
          kind: 'rect',
          x: pt.x,
          y: pt.y,
          w: 0,
          h: 0,
          color,
          strokeWidth: sizePreset.stroke * dpiScale,
        };
      } else if (tool === 'arrow') {
        initialDraft = {
          id: nextAnnId(),
          kind: 'arrow',
          x1: pt.x,
          y1: pt.y,
          x2: pt.x,
          y2: pt.y,
          color,
          strokeWidth: sizePreset.stroke * dpiScale,
        };
      } else if (tool === 'pen') {
        initialDraft = {
          id: nextAnnId(),
          kind: 'pen',
          points: [pt],
          color,
          strokeWidth: sizePreset.stroke * dpiScale,
        };
      } else if (tool === 'highlight') {
        initialDraft = {
          id: nextAnnId(),
          kind: 'highlight',
          points: [pt],
          color,
          strokeWidth: sizePreset.highlight * dpiScale,
        };
      } else if (tool === 'mosaic') {
        initialDraft = {
          id: nextAnnId(),
          kind: 'mosaic',
          x: pt.x,
          y: pt.y,
          w: 0,
          h: 0,
          blockSize: Math.round(sizePreset.mosaic * dpiScale),
        };
      }

      if (initialDraft) {
        dragRef.current = {
          kind: 'draw-annotation',
          startX: pt.x,
          startY: pt.y,
        };
        draftAnnRef.current = initialDraft;
        setDraftAnn(initialDraft);
      }
    };

    const cssSelection = useMemo(
      () => ({
        left: selection.x / scale,
        top: selection.y / scale,
        width: selection.w / scale,
        height: selection.h / scale,
      }),
      [selection, scale],
    );

    const showTextStyleControls =
      tool === 'text' || editingText !== null || selectedTextId !== null;

    const toolbarPos = useMemo(() => {
      const estWidth = showTextStyleControls ? 576 : 540;
      const estHeight = 42;
      const margin = 8;
      const minLeft = bounds.left + margin;
      const rawLeft = cssSelection.left + cssSelection.width - estWidth;
      const left = Math.max(minLeft, Math.min(rawLeft, bounds.right - estWidth - margin));
      const belowTop = cssSelection.top + cssSelection.height + margin;
      if (belowTop + estHeight <= bounds.bottom - margin) {
        return { left, top: belowTop };
      }
      // Above the selection the size label comes first; the toolbar goes on top of it.
      const aboveTop = cssSelection.top - reservedAbove - estHeight - margin;
      if (aboveTop >= bounds.top + margin) {
        return { left, top: aboveTop };
      }
      return {
        left,
        top: Math.max(
          bounds.top + margin,
          cssSelection.top + cssSelection.height - estHeight - margin,
        ),
      };
    }, [cssSelection, showTextStyleControls, bounds, reservedAbove]);

    const allVectorAnns = (draftAnn ? [...annotations, draftAnn] : annotations).filter(
      (a) => a.kind !== 'text',
    );
    const placedTextAnns = annotations.filter(
      (a): a is Extract<SnapshotAnnotation, { kind: 'text' }> =>
        a.kind === 'text' && a.id !== editingText?.id,
    );
    const canInteractWithText = interactive && (tool === 'select' || tool === 'text');

    const toolButtons: { id: SnapshotTool; labelKey: string; icon: React.ReactNode }[] = [
      {
        id: 'select',
        labelKey: 'snapshot.tool_select',
        icon: (
          <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M3 2l9.5 6.5-4.3.7-1.7 4.3L3 2z" strokeLinejoin="round" />
          </svg>
        ),
      },
      {
        id: 'rect',
        labelKey: 'snapshot.tool_rect',
        icon: (
          <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7">
            <rect x="2.2" y="3.2" width="11.6" height="9.6" rx="1" />
          </svg>
        ),
      },
      {
        id: 'arrow',
        labelKey: 'snapshot.tool_arrow',
        icon: (
          <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path d="M3 13L12.5 3.5M7 3.5h5.5V9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ),
      },
      {
        id: 'pen',
        labelKey: 'snapshot.tool_pen',
        icon: (
          <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M11.5 2.5l2 2L5.5 12.5 2.5 13.5l1-3 8-8z" strokeLinejoin="round" />
          </svg>
        ),
      },
      {
        id: 'highlight',
        labelKey: 'snapshot.tool_highlight',
        icon: (
          <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M9.8 2.5l3.7 3.7-6.3 6.3-3.7-3.7 6.3-6.3z" strokeLinejoin="round" />
            <path d="M2.5 13.5h5" strokeLinecap="round" strokeWidth="2.2" />
          </svg>
        ),
      },
      {
        id: 'mosaic',
        labelKey: 'snapshot.tool_mosaic',
        icon: (
          <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="currentColor">
            <rect x="2" y="2" width="4" height="4" opacity="0.95" />
            <rect x="6" y="2" width="4" height="4" opacity="0.4" />
            <rect x="10" y="2" width="4" height="4" opacity="0.95" />
            <rect x="2" y="6" width="4" height="4" opacity="0.4" />
            <rect x="6" y="6" width="4" height="4" opacity="0.95" />
            <rect x="10" y="6" width="4" height="4" opacity="0.4" />
            <rect x="2" y="10" width="4" height="4" opacity="0.95" />
            <rect x="6" y="10" width="4" height="4" opacity="0.4" />
            <rect x="10" y="10" width="4" height="4" opacity="0.95" />
          </svg>
        ),
      },
      {
        id: 'text',
        labelKey: 'snapshot.tool_text',
        icon: (
          <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path d="M3 3.5h10M8 3.5v9.5M5.5 13h5" strokeLinecap="round" />
          </svg>
        ),
      },
    ];

    const editingSizePreset = editingText
      ? (SNAPSHOT_SIZES[editingText.sizeIdx] ?? SNAPSHOT_SIZES[1])
      : (SNAPSHOT_SIZES[sizeIdx] ?? SNAPSHOT_SIZES[1]);
    const editingVisual = editingText
      ? resolveSnapshotTextVisual(editingText.color, editingText.background)
      : null;
    const editingPadX = editingText?.background ? Math.round(editingSizePreset.font * 0.36) : 0;
    const editingPadY = editingText?.background ? Math.round(editingSizePreset.font * 0.2) : 0;
    const editingRadius = editingText?.background
      ? Math.max(4, Math.round(editingSizePreset.font * 0.25))
      : 2;

    const selectionCursor =
      tool === 'select'
        ? 'move'
        : tool === 'text'
          ? 'text'
          : tool === 'mosaic' || tool === 'highlight'
            ? 'crosshair'
            : aimCursor;

    return (
      <>
        {/* Vector annotation layer mapped 1:1 to frame pixels */}
        <svg
          data-testid="snapshot-annotations-svg"
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={`0 0 ${capture.width} ${capture.height}`}
          preserveAspectRatio="none"
        >
          {allVectorAnns.map((ann) => {
            if (ann.kind === 'rect') {
              return (
                <rect
                  key={ann.id}
                  x={ann.x}
                  y={ann.y}
                  width={ann.w}
                  height={ann.h}
                  fill="none"
                  stroke={ann.color}
                  strokeWidth={ann.strokeWidth}
                  strokeLinejoin="round"
                />
              );
            }
            if (ann.kind === 'mosaic') {
              return draftAnn && ann.id === draftAnn.id ? (
                <rect
                  key={ann.id}
                  x={ann.x}
                  y={ann.y}
                  width={ann.w}
                  height={ann.h}
                  fill="rgba(255,255,255,0.18)"
                  stroke="#38bdf8"
                  strokeWidth={Math.max(1.5, scale * 1.5)}
                  strokeDasharray="6 4"
                />
              ) : null;
            }
            if (ann.kind === 'arrow') {
              const head = buildArrowHeadPoints(ann.x1, ann.y1, ann.x2, ann.y2, ann.strokeWidth);
              if (!head) return null;
              return (
                <g key={ann.id}>
                  <line
                    x1={ann.x1}
                    y1={ann.y1}
                    x2={head.shaftEndX}
                    y2={head.shaftEndY}
                    stroke={ann.color}
                    strokeWidth={ann.strokeWidth}
                    strokeLinecap="round"
                  />
                  <polygon points={head.polygon} fill={ann.color} />
                </g>
              );
            }
            if (ann.kind === 'pen' || ann.kind === 'highlight') {
              if (ann.points.length < 2) return null;
              const pts = ann.points.map((p) => `${p.x},${p.y}`).join(' ');
              return (
                <polyline
                  key={ann.id}
                  points={pts}
                  fill="none"
                  stroke={ann.color}
                  strokeWidth={ann.strokeWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={ann.kind === 'highlight' ? 0.36 : 1}
                />
              );
            }
            return null;
          })}
        </svg>

        {/* The selected region: the tools draw in it, and it moves when none is active */}
        {interactive && (
          <div
            data-testid="snapshot-selection-box"
            className="pointer-events-auto absolute"
            style={{
              left: cssSelection.left,
              top: cssSelection.top,
              width: cssSelection.width,
              height: cssSelection.height,
              cursor: selectionCursor,
            }}
            onPointerDown={handleSelectionPointerDown}
            onDoubleClick={(e) => {
              if (tool === 'select' && !editingText && !selectedTextId) {
                e.stopPropagation();
                void handleCopyAndDone();
              }
            }}
          />
        )}

        {/* WYSIWYG interactive layer for placed text annotations (0px shift vs inline editor) */}
        <div
          data-testid="snapshot-text-layer"
          className="pointer-events-none absolute inset-0 z-10"
        >
          {placedTextAnns.map((txt) => {
            const cssFont = txt.fontSize / Math.max(1, scale);
            const visual = resolveSnapshotTextVisual(txt.color, txt.background);
            const padX = txt.background ? Math.round(cssFont * 0.36) : 0;
            const padY = txt.background ? Math.round(cssFont * 0.2) : 0;
            const radius = txt.background ? Math.max(4, Math.round(cssFont * 0.25)) : 2;
            const isSelected = selectedTextId === txt.id;

            return (
              <div
                key={txt.id}
                data-testid={`snapshot-text-item-${txt.id}`}
                data-selected={isSelected ? 'true' : 'false'}
                data-bg={txt.background ? 'true' : 'false'}
                className={`absolute whitespace-pre font-semibold transition-shadow ${
                  canInteractWithText ? 'pointer-events-auto cursor-move' : 'pointer-events-none'
                } ${
                  isSelected
                    ? 'outline outline-1 outline-sky-400 ring-2 ring-sky-400/25'
                    : canInteractWithText
                      ? 'hover:outline hover:outline-1 hover:outline-dashed hover:outline-sky-400/80'
                      : ''
                }`}
                style={{
                  left: txt.x / scale,
                  top: txt.y / scale,
                  fontSize: `${cssFont}px`,
                  lineHeight: SNAPSHOT_TEXT_LINE_HEIGHT,
                  fontFamily: SNAPSHOT_TEXT_FONT_FAMILY,
                  color: visual.textColor,
                  backgroundColor: visual.pillBackground ?? 'transparent',
                  textShadow: buildTextShadowHalo(visual.haloColor),
                  padding: `${padY}px ${padX}px`,
                  borderRadius: `${radius}px`,
                }}
                onPointerDown={(e) => {
                  if (!canInteractWithText || e.button !== 0 || !Number.isFinite(e.clientX)) return;
                  e.stopPropagation();
                  if (editingText) {
                    commitEditingText();
                  }
                  setSelectedTextId(txt.id);
                  const matchedColorIdx = SNAPSHOT_COLORS.findIndex((c) => c === txt.color);
                  if (matchedColorIdx >= 0) setColorIdx(matchedColorIdx);
                  setSizeIdx(findClosestSizeIdx(txt.fontSize, scale));
                  setTextBgEnabled(Boolean(txt.background));

                  const pt = clientToSource(e.clientX, e.clientY);
                  dragRef.current = {
                    kind: 'move-text',
                    startX: pt.x,
                    startY: pt.y,
                    textId: txt.id,
                    originTextX: txt.x,
                    originTextY: txt.y,
                    hasMoved: false,
                  };
                }}
                onDoubleClick={(e) => {
                  if (!canInteractWithText) return;
                  e.stopPropagation();
                  dragRef.current = null;
                  const matchedColorIdx = SNAPSHOT_COLORS.findIndex((c) => c === txt.color);
                  if (matchedColorIdx >= 0) setColorIdx(matchedColorIdx);
                  const matchedSizeIdx = findClosestSizeIdx(txt.fontSize, scale);
                  setSizeIdx(matchedSizeIdx);
                  setTextBgEnabled(Boolean(txt.background));
                  setSelectedTextId(null);
                  setEditingText({
                    id: txt.id,
                    x: txt.x,
                    y: txt.y,
                    text: txt.text,
                    color: txt.color,
                    sizeIdx: matchedSizeIdx,
                    background: Boolean(txt.background),
                  });
                }}
              >
                {txt.text}
              </div>
            );
          })}
        </div>

        {/* Zero-chrome WYSIWYG auto-growing inline text editor */}
        {editingText && editingVisual && (
          <div
            data-testid="snapshot-text-editor"
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute z-20"
            style={{
              left: Math.max(4, Math.min(editingText.x / scale, viewportW - 40)),
              top: Math.max(4, Math.min(editingText.y / scale, viewportH - 32)),
            }}
          >
            {/* Invisible 6px drag perimeter around the dashed border so user can reposition while editing */}
            <div
              data-testid="snapshot-text-drag-ring"
              onPointerDown={(e) => {
                if (e.button !== 0 || !Number.isFinite(e.clientX)) return;
                if (e.target === textInputRef.current) return;
                e.stopPropagation();
                e.preventDefault();
                const pt = clientToSource(e.clientX, e.clientY);
                dragRef.current = {
                  kind: 'move-editing-text',
                  startX: pt.x,
                  startY: pt.y,
                  originTextX: editingText.x,
                  originTextY: editingText.y,
                };
              }}
              className="-m-1.5 inline-block cursor-move p-1.5"
            >
              <div
                className="inline-grid border border-dashed border-sky-400/90"
                style={{
                  backgroundColor: editingVisual.pillBackground ?? 'transparent',
                  borderRadius: `${editingRadius}px`,
                }}
              >
                {/* Hidden CSS Grid mirror auto-sizes both width and height per character */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none invisible col-start-1 row-start-1 whitespace-pre font-semibold"
                  style={{
                    fontSize: `${editingSizePreset.font}px`,
                    lineHeight: SNAPSHOT_TEXT_LINE_HEIGHT,
                    fontFamily: SNAPSHOT_TEXT_FONT_FAMILY,
                    padding: `${editingPadY}px ${editingPadX}px`,
                    minWidth: '1ch',
                  }}
                >
                  {(editingText.text || t('snapshot.text_placeholder')) +
                    (editingText.text.endsWith('\n') ? ' ' : '')}
                </span>
                <textarea
                  ref={textInputRef}
                  data-testid="snapshot-text-input"
                  value={editingText.text}
                  placeholder={t('snapshot.text_placeholder')}
                  rows={1}
                  spellCheck={false}
                  onChange={(e) =>
                    setEditingText((prev) => (prev ? { ...prev, text: e.target.value } : null))
                  }
                  onPointerDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    // Strict IME composition guard (Chinese / Japanese / Korean input methods)
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      return;
                    }
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      e.stopPropagation();
                      commitEditingText();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setEditingText(null);
                    }
                  }}
                  className="col-start-1 row-start-1 h-full w-full cursor-text resize-none overflow-hidden bg-transparent font-semibold outline-none placeholder:text-sky-300/75"
                  style={{
                    fontSize: `${editingSizePreset.font}px`,
                    lineHeight: SNAPSHOT_TEXT_LINE_HEIGHT,
                    fontFamily: SNAPSHOT_TEXT_FONT_FAMILY,
                    color: editingVisual.textColor,
                    textShadow: buildTextShadowHalo(editingVisual.haloColor),
                    padding: `${editingPadY}px ${editingPadX}px`,
                    whiteSpace: 'pre',
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {/* Floating action toolbar */}
        {interactive && selection.w >= 8 && selection.h >= 8 && (
          <div
            data-testid="snapshot-toolbar"
            className="pointer-events-auto absolute z-30 flex flex-nowrap items-center gap-1 rounded-lg border border-white/15 bg-neutral-900/95 px-2 py-1.5 text-neutral-100 shadow-2xl"
            style={{ left: toolbarPos.left, top: toolbarPos.top }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {/* Annotation tools */}
            {toolButtons.map((btn) => {
              const active = tool === btn.id;
              return (
                <button
                  key={btn.id}
                  type="button"
                  data-testid={`snapshot-tool-${btn.id}`}
                  title={t(btn.labelKey)}
                  aria-label={t(btn.labelKey)}
                  aria-pressed={active}
                  onClick={() => {
                    if (editingText) commitEditingText();
                    setTool(btn.id);
                    if (btn.id !== 'select' && btn.id !== 'text') {
                      setSelectedTextId(null);
                    }
                  }}
                  className={`flex h-7 w-7 items-center justify-center rounded transition-colors ${
                    active ? 'bg-sky-500 text-white' : 'text-neutral-200 hover:bg-white/10'
                  }`}
                >
                  {btn.icon}
                </button>
              );
            })}

            <span className="mx-1 h-4 w-px bg-white/15" />

            {/* 5 High-contrast colors (onMouseDown preventDefault preserves active text cursor focus) */}
            <div className="flex items-center gap-1">
              {SNAPSHOT_COLORS.map((hex, idx) => (
                <button
                  key={hex}
                  type="button"
                  data-testid={`snapshot-color-${idx}`}
                  aria-label={hex}
                  aria-pressed={colorIdx === idx}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleSelectColor(idx)}
                  className={`h-4 w-4 rounded-full border transition-transform ${
                    colorIdx === idx
                      ? 'scale-110 border-white ring-1 ring-sky-400'
                      : 'border-white/30 hover:scale-105'
                  }`}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>

            {/* 3 Stroke / font sizes */}
            <div className="ms-1 flex items-center gap-1">
              {[6, 9, 12].map((dotPx, idx) => (
                <button
                  key={dotPx}
                  type="button"
                  data-testid={`snapshot-size-${idx}`}
                  aria-label={`size-${idx}`}
                  aria-pressed={sizeIdx === idx}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleSelectSize(idx)}
                  className={`flex h-6 w-6 items-center justify-center rounded ${
                    sizeIdx === idx ? 'bg-white/20' : 'hover:bg-white/10'
                  }`}
                >
                  <span
                    className="rounded-full bg-current"
                    style={{ width: dotPx, height: dotPx }}
                  />
                </button>
              ))}
            </div>

            {/* Contextual text background pill toggle (shown only when adding/editing/selecting text) */}
            {showTextStyleControls && (
              <button
                type="button"
                data-testid="snapshot-text-bg-toggle"
                title={t('snapshot.text_bg_toggle')}
                aria-label={t('snapshot.text_bg_toggle')}
                aria-pressed={textBgEnabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleToggleTextBg}
                className={`ms-0.5 flex h-6 w-6 items-center justify-center rounded text-[11px] font-bold transition-colors ${
                  textBgEnabled
                    ? 'bg-sky-500 text-white'
                    : 'border border-white/25 text-neutral-200 hover:bg-white/10'
                }`}
              >
                A
              </button>
            )}

            <span className="mx-1 h-4 w-px bg-white/15" />

            {/* Auto-trim, Undo, Redo */}
            <button
              type="button"
              data-testid="snapshot-auto-trim"
              title={t('snapshot.auto_trim')}
              aria-label={t('snapshot.auto_trim')}
              onClick={handleAutoTrim}
              className="flex h-7 w-7 items-center justify-center rounded text-neutral-200 hover:bg-white/10"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M5 2v9h9M2 5h9v9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            <button
              type="button"
              data-testid="snapshot-undo"
              title={t('snapshot.undo')}
              aria-label={t('snapshot.undo')}
              disabled={history.length === 0 && !editingText}
              onClick={handleUndo}
              className="flex h-7 w-7 items-center justify-center rounded text-neutral-200 hover:bg-white/10 disabled:opacity-35"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M5.5 4L2.5 7l3 3M3 7h6.5a3.5 3.5 0 110 7H7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            <button
              type="button"
              data-testid="snapshot-redo"
              title={t('snapshot.redo')}
              aria-label={t('snapshot.redo')}
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              className="flex h-7 w-7 items-center justify-center rounded text-neutral-200 hover:bg-white/10 disabled:opacity-35"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M10.5 4l3 3-3 3M13 7H6.5a3.5 3.5 0 100 7H9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            <span className="mx-1 h-4 w-px bg-white/15" />

            {/* Save PNG, Cancel, Copy & Done */}
            <button
              type="button"
              data-testid="snapshot-save"
              title={t('snapshot.save_png')}
              aria-label={t('snapshot.save_png')}
              disabled={busyExport}
              onClick={() => void handleSavePng()}
              className="flex h-7 w-7 items-center justify-center rounded text-neutral-200 hover:bg-white/10 disabled:opacity-40"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M8 2.5v7.5m0 0L5.2 7.2M8 10l2.8-2.8M2.5 12.5h11" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            <button
              type="button"
              data-testid="snapshot-cancel"
              title={t('snapshot.cancel')}
              aria-label={t('snapshot.cancel')}
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded text-rose-400 hover:bg-rose-500/20"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
              </svg>
            </button>

            <button
              type="button"
              data-testid="snapshot-confirm"
              title={t('snapshot.copy_done')}
              aria-label={t('snapshot.copy_done')}
              disabled={busyExport}
              onClick={() => void handleCopyAndDone()}
              className="flex h-7 items-center justify-center rounded bg-emerald-500 px-2.5 text-white hover:bg-emerald-400 disabled:opacity-40"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.1">
                <path d="M3 8.5l3.2 3.2L13 4.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        )}
      </>
    );
  },
);
