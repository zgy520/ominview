import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { engineClient } from '../../services/engineClient';
import { Magnifier } from './chrome/Magnifier';
import { SelectionFrame } from './chrome/SelectionFrame';
import { ShortcutPanel } from './chrome/ShortcutPanel';
import { SizeLabel } from './chrome/SizeLabel';
import { copySnapshot, saveSnapshot, type ExportOutcome } from './exportActions';
import {
  LegacyAnnotator,
  type LegacyAnnotatorHandle,
  type MosaicRegion,
} from './LegacyAnnotator';
import { formatColor, pixelAt, type ColorFormat } from './model/color';
import { frameBounds, monitorAt, type SnapshotFrame } from './model/frame';
import {
  clampPoint,
  handleAnchor,
  moveRect,
  rectFromDrag,
  rectHeight,
  rectWidth,
  resizeRect,
  resizeRectTo,
  type HandleId,
  type PxPoint,
  type PxRect,
} from './model/geometry';
import { placeSizeLabel } from './model/placement';
import { detectTarget, detectionShowsHandles } from './model/windows';
import {
  applyMosaicToImageData,
  type SnapshotRect,
  type SnapshotTool,
} from './snapshotCanvas';
import {
  crosshairCursor,
  DIM_COLOR,
  DRAG_THRESHOLD,
  SELECTION_NUDGE_FAST,
  SIZE_LABEL,
} from './tokens';

export interface SnapshotStudioProps {
  /** The frozen desktop; `null` while none is on screen. */
  frame: SnapshotFrame | null;
  /** Called once the frame is on the canvas, so the overlay window can be revealed. */
  onFramePainted?: () => void;
  onClose: () => void;
  onCopied: () => void;
  onSaved: () => void;
  onError?: () => void;
}

/**
 * `framing`: nothing is selected yet, the window under the pointer is offered.
 * `selecting`: a selection is being dragged out.
 * `selected`: the selection stands and can be moved, resized, annotated and exported.
 */
type Phase = 'framing' | 'selecting' | 'selected';

type DragState =
  /** Pressed, but not yet moved far enough to count as a drag. */
  | { kind: 'press'; start: PxPoint }
  | { kind: 'create'; start: PxPoint }
  | { kind: 'move'; start: PxPoint; origin: PxRect }
  /** `offset`: where the handle was grabbed, relative to the pixel it drags. */
  | { kind: 'resize'; handle: HandleId; offset: PxPoint };

const COPIED_FLASH_MS = 1500;

/**
 * CSS pixels per stage pixel. The overlay window is exactly as large as the frame, so this is
 * the inverse of the device pixel ratio; a window of another size gets the frame fitted to it.
 */
function computeStageScale(frameWidth: number): number {
  if (typeof window === 'undefined') return 1;
  const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  const viewportWidth = document.documentElement.getBoundingClientRect().width;
  if (frameWidth > 0 && viewportWidth > 0 && Math.abs(viewportWidth * dpr - frameWidth) > 2) {
    return viewportWidth / frameWidth;
  }
  return 1 / dpr;
}

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
}

/** Whether a key event is the letter key `letter`, whatever Shift or Caps Lock did to it. */
function isLetterKey(e: KeyboardEvent, letter: string): boolean {
  if (e.key.length === 1) return e.key.toLowerCase() === letter;
  return e.code === `Key${letter.toUpperCase()}`;
}

function toLegacyRect(rect: PxRect): SnapshotRect {
  return { x: rect.left, y: rect.top, w: rectWidth(rect), h: rectHeight(rect) };
}

/**
 * The capture UI on top of a frozen desktop frame. Lengths on this stage are physical pixels
 * of the frame; the root element is scaled so that one of them covers one screen pixel.
 */
export function SnapshotStudio({
  frame,
  onFramePainted,
  onClose,
  onCopied,
  onSaved,
  onError,
}: SnapshotStudioProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const annotatorRef = useRef<LegacyAnnotatorHandle | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const pointerRef = useRef<PxPoint | null>(null);
  const exportingRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);

  const [phase, setPhase] = useState<Phase>('framing');
  const [selection, setSelection] = useState<PxRect | null>(null);
  const [pointer, setPointer] = useState<PxPoint | null>(null);
  const [magnifierOn, setMagnifierOn] = useState(true);
  const [colorFormat, setColorFormat] = useState<ColorFormat>('rgb');
  const [copiedColor, setCopiedColor] = useState<string | null>(null);
  const [tool, setTool] = useState<SnapshotTool>('select');
  const [mosaics, setMosaics] = useState<MosaicRegion[]>([]);
  const [stageScale, setStageScale] = useState(1);
  const [session, setSession] = useState(0);

  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;

  // A new frame starts a new session: nothing carries over from the previous capture.
  useEffect(() => {
    dragRef.current = null;
    pointerRef.current = frame?.cursor ?? null;
    setPhase('framing');
    setSelection(null);
    setPointer(frame?.cursor ?? null);
    setMagnifierOn(true);
    setColorFormat('rgb');
    setCopiedColor(null);
    setTool('select');
    setMosaics([]);
    setSession((n) => n + 1);
  }, [frame]);

  useEffect(() => {
    if (!frame) return;
    const update = () => setStageScale(computeStageScale(frame.width));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [frame]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  // The frozen frame goes onto the canvas before the browser paints.
  useLayoutEffect(() => {
    if (!frame) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== frame.width) canvas.width = frame.width;
    if (canvas.height !== frame.height) canvas.height = frame.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let pixels = frame.rgba;
    if (mosaics.length > 0) {
      pixels = new Uint8ClampedArray(frame.rgba);
      for (const region of mosaics) {
        applyMosaicToImageData(pixels, frame.width, frame.height, region, region.blockSize);
      }
    }
    // Wrapping the pixels instead of copying them into a fresh ImageData saves a full frame.
    const image = new ImageData(
      pixels as Uint8ClampedArray<ArrayBuffer>,
      frame.width,
      frame.height,
    );
    ctx.putImageData(image, 0, 0);
  }, [frame, mosaics]);

  const onFramePaintedRef = useRef(onFramePainted);
  onFramePaintedRef.current = onFramePainted;
  useEffect(() => {
    if (!frame || !onFramePaintedRef.current) return;
    let rafId: number | null = null;
    const notify = () => onFramePaintedRef.current?.();
    if (typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(notify);
    } else {
      notify();
    }
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [frame]);

  const toStage = useCallback(
    (clientX: number, clientY: number): PxPoint => {
      if (!frame) return { x: 0, y: 0 };
      return clampPoint({ x: clientX / stageScale, y: clientY / stageScale }, frameBounds(frame));
    },
    [frame, stageScale],
  );

  const finishExport = useCallback(
    (outcome: ExportOutcome, onDone: () => void) => {
      exportingRef.current = false;
      if (outcome === 'done') {
        onDone();
        onClose();
      } else if (outcome === 'failed') {
        onError?.();
      }
    },
    [onClose, onError],
  );

  // Pointer moves and releases are followed on the window: a drag may leave any element.
  useEffect(() => {
    if (!frame) return;
    const bounds = frameBounds(frame);

    const onPointerMove = (e: PointerEvent) => {
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      const p = toStage(e.clientX, e.clientY);
      const drag = dragRef.current;
      if (drag?.kind === 'press') {
        const travelled = Math.max(Math.abs(p.x - drag.start.x), Math.abs(p.y - drag.start.y));
        if (travelled >= DRAG_THRESHOLD) {
          dragRef.current = { kind: 'create', start: drag.start };
          setPhase('selecting');
          setSelection(rectFromDrag(drag.start, p, bounds, e.shiftKey));
        }
      } else if (drag?.kind === 'create') {
        setSelection(rectFromDrag(drag.start, p, bounds, e.shiftKey));
      } else if (drag?.kind === 'move') {
        setSelection(moveRect(drag.origin, p.x - drag.start.x, p.y - drag.start.y, bounds));
      } else if (drag?.kind === 'resize') {
        const target = { x: p.x - drag.offset.x, y: p.y - drag.offset.y };
        setSelection((prev) => (prev ? resizeRect(prev, drag.handle, target, bounds) : prev));
      }

      const previous = pointerRef.current;
      pointerRef.current = p;
      // Once a selection stands, only the monitor under the pointer still matters.
      if (
        phaseRef.current !== 'selected' ||
        !previous ||
        monitorAt(frame.monitors, previous) !== monitorAt(frame.monitors, p)
      ) {
        setPointer(p);
      }
    };

    const onPointerUp = () => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      if (drag.kind === 'create') {
        setPhase('selected');
      } else if (drag.kind === 'press' && phaseRef.current === 'framing') {
        // A click without a drag takes the window under the pointer.
        setSelection(detectTarget(frame, drag.start));
        setPhase('selected');
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [frame, toStage]);

  // Keyboard, ahead of everything else in the window.
  useEffect(() => {
    if (!frame) return;
    const bounds = frameBounds(frame);

    const flashCopied = (text: string) => {
      setCopiedColor(text);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedColor(null);
        copiedTimerRef.current = null;
      }, COPIED_FLASH_MS);
    };

    const exportDetected = (kind: 'copy' | 'save') => {
      const at = pointerRef.current;
      if (!at || exportingRef.current) return;
      exportingRef.current = true;
      const crop = toLegacyRect(detectTarget(frame, at));
      if (kind === 'copy') {
        void copySnapshot(frame, crop, []).then((outcome) => finishExport(outcome, onCopied));
      } else {
        void saveSnapshot(frame, crop, []).then((outcome) => finishExport(outcome, onSaved));
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // The size label and the text tool handle the keys typed into them.
      if (isTextInput(e.target)) return;
      const current = phaseRef.current;
      if (current === 'selected' && annotatorRef.current?.handleKeyDown(e)) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Alt') {
        // Also keeps the window from entering its menu mode.
        e.preventDefault();
        if (!e.repeat) setMagnifierOn((on) => !on);
        return;
      }

      const command = (e.ctrlKey || e.metaKey) && !e.altKey;
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      if (plain) {
        const step = isLetterKey(e, 'w')
          ? [0, -1]
          : isLetterKey(e, 's')
            ? [0, 1]
            : isLetterKey(e, 'a')
              ? [-1, 0]
              : isLetterKey(e, 'd')
                ? [1, 0]
                : null;
        if (step) {
          e.preventDefault();
          void engineClient.nudgeSnapshotCursor(step[0], step[1]).catch(() => {});
          return;
        }
      }

      if (current === 'selected') {
        const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        if ((dx !== 0 || dy !== 0) && plain) {
          e.preventDefault();
          const distance = e.shiftKey ? SELECTION_NUDGE_FAST : 1;
          setSelection((prev) =>
            prev ? moveRect(prev, dx * distance, dy * distance, bounds) : prev,
          );
        }
        return;
      }

      // Aiming or dragging: the magnifier's keys and the shortcuts for the detected window.
      if (e.key === 'Shift') {
        if (!e.repeat) setColorFormat((format) => (format === 'rgb' ? 'hex' : 'rgb'));
        return;
      }
      if (command && isLetterKey(e, 'c')) {
        e.preventDefault();
        exportDetected('copy');
        return;
      }
      if (command && isLetterKey(e, 's')) {
        e.preventDefault();
        exportDetected('save');
        return;
      }
      if (plain && isLetterKey(e, 'c')) {
        const at = pointerRef.current;
        const color = at ? pixelAt(frame, at) : null;
        if (!color || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
        e.preventDefault();
        const text = formatColor(color, colorFormat);
        void navigator.clipboard
          .writeText(text)
          .then(() => flashCopied(text))
          .catch(() => {});
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') e.preventDefault();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [frame, colorFormat, finishExport, onClose, onCopied, onSaved]);

  const legacySelection = useMemo(() => (selection ? toLegacyRect(selection) : null), [selection]);

  const handleMosaicChange = useCallback((regions: MosaicRegion[]) => {
    setMosaics((prev) => (prev.length === 0 && regions.length === 0 ? prev : regions));
  }, []);

  const handleLegacySelectionChange = useCallback((rect: SnapshotRect) => {
    setSelection({
      left: Math.round(rect.x),
      top: Math.round(rect.y),
      right: Math.round(rect.x + rect.w),
      bottom: Math.round(rect.y + rect.h),
    });
  }, []);

  if (!frame) return null;

  const bounds = frameBounds(frame);
  const detected = phase === 'framing' && pointer ? detectTarget(frame, pointer) : null;
  const activeRect = phase === 'framing' ? detected : selection;
  const pointerMonitor = monitorAt(frame.monitors, pointer ?? { x: 0, y: 0 });
  const rectMonitor = activeRect
    ? monitorAt(frame.monitors, { x: activeRect.left, y: activeRect.top })
    : pointerMonitor;
  const drawing = tool !== 'select';

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    if (e.button === 2) {
      // Right-click backs out while nothing is selected yet.
      if (phase !== 'selected') onClose();
      return;
    }
    if (e.button !== 0) return;
    if (phase === 'selected') {
      if (annotatorRef.current?.handleOutsidePress()) return;
      // With a drawing tool active the area around the selection is inert.
      if (drawing) return;
    }
    dragRef.current = { kind: 'press', start: toStage(e.clientX, e.clientY) };
  };

  const handleMoveRequest = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!selection) return;
    dragRef.current = {
      kind: 'move',
      start: toStage(e.clientX, e.clientY),
      origin: selection,
    };
  };

  const handleHandlePointerDown = (handle: HandleId, e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !selection || !Number.isFinite(e.clientX)) return;
    e.stopPropagation();
    annotatorRef.current?.handleOutsidePress();
    const p = toStage(e.clientX, e.clientY);
    const anchor = handleAnchor(selection, handle);
    dragRef.current = { kind: 'resize', handle, offset: { x: p.x - anchor.x, y: p.y - anchor.y } };
  };

  const labelInside = activeRect ? placeSizeLabel(activeRect, rectMonitor).inside : false;
  const annotatorScale = rectMonitor.scale;
  // A cursor image is sized in CSS pixels; this makes it as large as on the pointer's monitor.
  const aimCursor = crosshairCursor(pointerMonitor.scale * stageScale);

  return (
    <div
      data-testid="snapshot-studio-overlay"
      data-phase={phase}
      className="fixed left-0 top-0 z-[70] select-none overflow-hidden"
      style={{
        width: frame.width,
        height: frame.height,
        transform: `scale(${stageScale})`,
        transformOrigin: '0 0',
        cursor: phase === 'selected' && drawing ? 'not-allowed' : aimCursor,
      }}
      onPointerDown={handleStagePointerDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas
        ref={canvasRef}
        data-testid="snapshot-frame-canvas"
        className="pointer-events-none absolute left-0 top-0 block"
        style={{ width: frame.width, height: frame.height, imageRendering: 'pixelated' }}
      />

      {activeRect ? (
        <SelectionFrame
          rect={activeRect}
          stageWidth={frame.width}
          stageHeight={frame.height}
          showHandles={phase === 'framing' ? detectionShowsHandles(activeRect) : true}
          onHandlePointerDown={phase === 'selected' ? handleHandlePointerDown : undefined}
        />
      ) : (
        <div
          data-testid="snapshot-dim-all"
          className="pointer-events-none absolute inset-0"
          style={{ backgroundColor: DIM_COLOR }}
        />
      )}

      {/* Below the tools and the handles: where they overlap, the hint gives way. */}
      <ShortcutPanel stage={phase === 'selected' ? 'selected' : 'framing'} monitor={pointerMonitor} />

      {selection && legacySelection && (
        <div
          data-testid="snapshot-annotator-space"
          className="pointer-events-none absolute left-0 top-0"
          style={{
            width: frame.width / annotatorScale,
            height: frame.height / annotatorScale,
            transform: `scale(${annotatorScale})`,
            transformOrigin: '0 0',
          }}
        >
          <LegacyAnnotator
            key={session}
            ref={annotatorRef}
            capture={frame}
            selection={legacySelection}
            scale={annotatorScale}
            bounds={{
              left: rectMonitor.rect.left / annotatorScale,
              top: rectMonitor.rect.top / annotatorScale,
              right: rectMonitor.rect.right / annotatorScale,
              bottom: rectMonitor.rect.bottom / annotatorScale,
            }}
            reservedAbove={labelInside ? 0 : SIZE_LABEL.gap + SIZE_LABEL.height}
            interactive={phase === 'selected'}
            aimCursor={aimCursor}
            clientToSource={toStage}
            onToolChange={setTool}
            onMoveRequest={handleMoveRequest}
            onMosaicChange={handleMosaicChange}
            onSelectionChange={handleLegacySelectionChange}
            onClose={onClose}
            onCopied={onCopied}
            onSaved={onSaved}
            onError={onError}
          />
        </div>
      )}

      {activeRect && (
        <SizeLabel
          rect={activeRect}
          monitor={rectMonitor}
          onResize={
            phase === 'selected'
              ? (width, height) =>
                  setSelection((prev) => (prev ? resizeRectTo(prev, width, height, bounds) : prev))
              : undefined
          }
        />
      )}

      {phase !== 'selected' && magnifierOn && pointer && (
        <Magnifier
          frame={frame}
          point={pointer}
          monitor={pointerMonitor}
          format={colorFormat}
          copied={copiedColor}
        />
      )}
    </div>
  );
}
