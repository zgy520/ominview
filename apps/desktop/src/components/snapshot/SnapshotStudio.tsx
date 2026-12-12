import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { engineClient } from '../../services/engineClient';
import { Annotator, type AnnotatorHandle } from './Annotator';
import { Magnifier } from './chrome/Magnifier';
import { ScrollView } from './chrome/ScrollView';
import { opacityLabelWidth } from './chrome/SecondaryBar';
import { SelectionFrame } from './chrome/SelectionFrame';
import { SizeLabel } from './chrome/SizeLabel';
import {
  copySnapshot,
  pinMenuLabels,
  pinSnapshot,
  saveSnapshot,
  type ExportOutcome,
} from './exportActions';
import { formatColor, pixelAt, type ColorFormat } from './model/color';
import {
  clampPointToMonitors,
  frameBounds,
  monitorAt,
  moveRectInMonitors,
  verticalBoundsForRect,
  type SnapshotFrame,
} from './model/frame';
import {
  handleAnchor,
  rectFromDrag,
  resizeRect,
  resizeRectTo,
  type HandleId,
  type PxPoint,
  type PxRect,
} from './model/geometry';
import { placeSecondaryBar, placeToolbar, type WidgetBox } from './model/placement';
import { secondaryBarLayout, type ToolId } from './model/toolbar';
import { detectTarget, detectionShowsHandles } from './model/windows';
import { composeRaster, regionsBounds, type MosaicRegion } from './render/raster';
import { crosshairCursor, DIM_COLOR, DRAG_THRESHOLD, SELECTION_NUDGE_FAST } from './tokens';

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
type Phase = 'framing' | 'selecting' | 'selected' | 'scroll';

type DragState =
  /** Pressed, but not yet moved far enough to count as a drag. */
  | { kind: 'press'; start: PxPoint }
  | { kind: 'create'; start: PxPoint }
  | { kind: 'move'; start: PxPoint; origin: PxRect }
  /** `offset`: where the handle was grabbed, relative to the pixel it drags. */
  | { kind: 'resize'; handle: HandleId; offset: PxPoint }
  /** The toolbar dragged by its handle; `origin`: how far it had been moved before. */
  | { kind: 'toolbar'; start: PxPoint; origin: PxPoint };

/** The pixelated regions, and the frame they were drawn on. */
interface MosaicState {
  frame: SnapshotFrame | null;
  regions: MosaicRegion[];
}

const COPIED_FLASH_MS = 1500;
const NO_OFFSET: PxPoint = { x: 0, y: 0 };
const NO_REGIONS: MosaicRegion[] = [];

export interface StageScale {
  x: number;
  y: number;
}

/**
 * CSS pixels per stage pixel on each axis. Fitting the overlay element directly to the
 * viewport rect keeps the outermost edges reachable even when fractional DPI or mixed-DPI
 * monitors round the viewport size by a pixel or two.
 */
export function computeStageScale(
  frameWidth: number,
  frameHeight: number,
  viewport?: { width: number; height: number },
  dpr?: number,
): StageScale {
  const ratio =
    dpr !== undefined && dpr > 0
      ? dpr
      : typeof window !== 'undefined' && window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;
  const rect =
    viewport ??
    (typeof document !== 'undefined'
      ? document.documentElement.getBoundingClientRect()
      : { width: 0, height: 0 });
  return {
    x: frameWidth > 0 && rect.width > 0 ? rect.width / frameWidth : 1 / ratio,
    y: frameHeight > 0 && rect.height > 0 ? rect.height / frameHeight : 1 / ratio,
  };
}

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
}

/** A focused slider is moved by the arrow keys itself. */
function sliderTakesKey(e: KeyboardEvent): boolean {
  return (
    e.target instanceof HTMLElement &&
    e.target.getAttribute('role') === 'slider' &&
    (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End')
  );
}

/** Whether a key event is the letter key `letter`, whatever Shift or Caps Lock did to it. */
function isLetterKey(e: KeyboardEvent, letter: string): boolean {
  if (e.key.length === 1) return e.key.toLowerCase() === letter;
  return e.code === `Key${letter.toUpperCase()}`;
}

/** A changed line is a new object, so comparing the lines themselves is enough. */
function sameRegion(a: MosaicRegion, b: MosaicRegion): boolean {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.w === b.w &&
    a.h === b.h &&
    a.block === b.block &&
    a.stroke === b.stroke
  );
}

function sameRegions(a: readonly MosaicRegion[], b: readonly MosaicRegion[]): boolean {
  return a.length === b.length && a.every((region, idx) => sameRegion(region, b[idx]));
}

/** The regions that are in only one of two lists: where the picture has to be painted anew. */
function changedRegions(
  before: readonly MosaicRegion[],
  after: readonly MosaicRegion[],
): MosaicRegion[] {
  return [
    ...before.filter((region) => !after.some((other) => sameRegion(region, other))),
    ...after.filter((region) => !before.some((other) => sameRegion(region, other))),
  ];
}

/** A widget moved by `offset`, as far as it stays on the stage. */
function shiftBox(box: WidgetBox, offset: PxPoint, stage: PxRect): WidgetBox {
  return {
    ...box,
    left: Math.max(stage.left, Math.min(box.left + offset.x, stage.right - box.width)),
    top: Math.max(stage.top, Math.min(box.top + offset.y, stage.bottom - box.height)),
  };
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
  const annotatorRef = useRef<AnnotatorHandle | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const pointerRef = useRef<PxPoint | null>(null);
  const exportingRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);
  /** The regions currently painted onto the canvas. */
  const paintedRegionsRef = useRef<MosaicRegion[]>(NO_REGIONS);

  const [phase, setPhase] = useState<Phase>('framing');
  const [scrollLocked, setScrollLocked] = useState(false);
  const [selection, setSelection] = useState<PxRect | null>(null);
  const [pointer, setPointer] = useState<PxPoint | null>(null);
  const [magnifierOn, setMagnifierOn] = useState(true);
  const [colorFormat, setColorFormat] = useState<ColorFormat>('rgb');
  const [copiedColor, setCopiedColor] = useState<string | null>(null);
  const [tool, setTool] = useState<ToolId | null>(null);
  const [mosaicState, setMosaicState] = useState<MosaicState>({ frame: null, regions: NO_REGIONS });
  const [toolbarOffset, setToolbarOffset] = useState<PxPoint>(NO_OFFSET);
  const [stageScale, setStageScale] = useState<StageScale>({ x: 1, y: 1 });
  const [session, setSession] = useState(0);

  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;

  // The word in front of an opacity slider differs in length from language to language.
  const { t } = useTranslation();
  const opacityLabel = t('snapshot.opacity');
  const labelWidth = useMemo(() => opacityLabelWidth(opacityLabel), [opacityLabel]);

  // Regions drawn on an earlier frame do not belong on this one.
  const mosaics = mosaicState.frame === frame ? mosaicState.regions : NO_REGIONS;

  // A new frame starts a new session: nothing carries over from the previous capture.
  useEffect(() => {
    dragRef.current = null;
    pointerRef.current = frame?.cursor ?? null;
    setPhase('framing');
    setScrollLocked(false);
    setSelection(null);
    setPointer(frame?.cursor ?? null);
    setMagnifierOn(true);
    setColorFormat('rgb');
    setCopiedColor(null);
    setTool(null);
    setToolbarOffset(NO_OFFSET);
    setSession((n) => n + 1);
  }, [frame]);

  useEffect(() => {
    if (!frame) return;
    const update = () => setStageScale(computeStageScale(frame.width, frame.height));
    update();
    window.addEventListener('resize', update);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update);
      observer.observe(document.documentElement);
    }

    let media: MediaQueryList | null = null;
    const onDprChange = () => {
      update();
      watchDpr();
    };
    const watchDpr = () => {
      if (media && typeof media.removeEventListener === 'function') {
        media.removeEventListener('change', onDprChange);
      }
      if (typeof window.matchMedia !== 'function') return;
      media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      if (typeof media.addEventListener === 'function') {
        media.addEventListener('change', onDprChange, { once: true });
      }
    };
    watchDpr();

    return () => {
      window.removeEventListener('resize', update);
      observer?.disconnect();
      if (media && typeof media.removeEventListener === 'function') {
        media.removeEventListener('change', onDprChange);
      }
    };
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
    paintedRegionsRef.current = NO_REGIONS;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Wrapping the pixels instead of copying them into a fresh ImageData saves a full frame.
    const image = new ImageData(
      frame.rgba as Uint8ClampedArray<ArrayBuffer>,
      frame.width,
      frame.height,
    );
    ctx.putImageData(image, 0, 0);
  }, [frame]);

  // Pixelated regions are painted over it: only the part where regions came, went or changed.
  useLayoutEffect(() => {
    if (!frame || paintedRegionsRef.current === mosaics) return;
    const dirty = regionsBounds(changedRegions(paintedRegionsRef.current, mosaics));
    paintedRegionsRef.current = mosaics;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx || !dirty) return;
    const part = composeRaster(frame, mosaics, dirty);
    if (part.width === 0 || part.height === 0) return;
    const image = new ImageData(
      part.rgba as Uint8ClampedArray<ArrayBuffer>,
      part.width,
      part.height,
    );
    ctx.putImageData(image, part.rect.left, part.rect.top);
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

  // A selection that moved takes the toolbar back to its place beside it.
  const selectionKey = selection
    ? `${selection.left},${selection.top},${selection.right},${selection.bottom}`
    : '';
  useEffect(() => {
    setToolbarOffset((offset) => (offset.x === 0 && offset.y === 0 ? offset : NO_OFFSET));
  }, [selectionKey]);

  const toStage = useCallback(
    (clientX: number, clientY: number): PxPoint => {
      if (!frame) return { x: 0, y: 0 };
      return clampPointToMonitors(
        { x: clientX / stageScale.x, y: clientY / stageScale.y },
        frame.monitors,
        frameBounds(frame),
      );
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

    const dragBoundsFor = (start: PxPoint, current: PxPoint, square: boolean): PxRect => {
      if (!square) return bounds;
      const startMonitor = monitorAt(frame.monitors, start);
      return startMonitor === monitorAt(frame.monitors, current) ? startMonitor.rect : bounds;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      const p = toStage(e.clientX, e.clientY);
      const drag = dragRef.current;
      if (drag?.kind === 'press') {
        const travelled = Math.max(Math.abs(p.x - drag.start.x), Math.abs(p.y - drag.start.y));
        if (travelled >= DRAG_THRESHOLD) {
          dragRef.current = { kind: 'create', start: drag.start };
          setPhase('selecting');
          setSelection(
            rectFromDrag(drag.start, p, dragBoundsFor(drag.start, p, e.shiftKey), e.shiftKey),
          );
        }
      } else if (drag?.kind === 'create') {
        setSelection(
          rectFromDrag(drag.start, p, dragBoundsFor(drag.start, p, e.shiftKey), e.shiftKey),
        );
      } else if (drag?.kind === 'move') {
        setSelection(
          moveRectInMonitors(
            drag.origin,
            p.x - drag.start.x,
            p.y - drag.start.y,
            bounds,
            frame.monitors,
          ),
        );
      } else if (drag?.kind === 'resize') {
        const target = { x: p.x - drag.offset.x, y: p.y - drag.offset.y };
        setSelection((prev) => (prev ? resizeRect(prev, drag.handle, target, bounds) : prev));
      } else if (drag?.kind === 'toolbar') {
        setToolbarOffset({
          x: drag.origin.x + p.x - drag.start.x,
          y: drag.origin.y + p.y - drag.start.y,
        });
      }

      const previous = pointerRef.current;
      pointerRef.current = p;
      // Once a selection stands, only the monitor under the pointer still matters.
      if (
        (phaseRef.current !== 'selected' && phaseRef.current !== 'scroll') ||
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

    const exportDetected = (kind: 'copy' | 'save' | 'pin') => {
      const at = pointerRef.current;
      if (!at || exportingRef.current) return;
      exportingRef.current = true;
      const crop = detectTarget(frame, at);
      if (kind === 'copy') {
        void copySnapshot(frame, crop, []).then((outcome) => finishExport(outcome, onCopied));
      } else if (kind === 'save') {
        void saveSnapshot(frame, crop, []).then((outcome) => finishExport(outcome, onSaved));
      } else {
        void pinSnapshot(frame, crop, [], pinMenuLabels(t)).then((outcome) =>
          finishExport(outcome, () => {}),
        );
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // The size label, a text being written and a focused slider handle their own keys.
      if (isTextInput(e.target) || sliderTakesKey(e)) return;
      const current = phaseRef.current;
      if (current === 'selected' && annotatorRef.current?.handleKeyDown(e)) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (current === 'scroll') return;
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
            prev
              ? moveRectInMonitors(prev, dx * distance, dy * distance, bounds, frame.monitors)
              : prev,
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
      if (command && isLetterKey(e, 't')) {
        e.preventDefault();
        exportDetected('pin');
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

    // The wheel turns the slider of the active tool: a line width, a block size, an opacity.
    const onWheel = (e: WheelEvent) => {
      if (phaseRef.current !== 'selected' || isTextInput(e.target)) return;
      if (annotatorRef.current?.handleWheel(e)) e.preventDefault();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('wheel', onWheel);
    };
  }, [frame, colorFormat, finishExport, onClose, onCopied, onSaved, t]);

  const handleMosaicChange = useCallback(
    (regions: MosaicRegion[]) => {
      setMosaicState((prev) => {
        const before = prev.frame === frame ? prev.regions : NO_REGIONS;
        if (sameRegions(before, regions)) return prev.frame === frame ? prev : { frame, regions: before };
        return { frame, regions };
      });
    },
    [frame],
  );

  if (!frame) return null;

  const bounds = frameBounds(frame);
  const detected = phase === 'framing' && pointer ? detectTarget(frame, pointer) : null;
  const activeRect = phase === 'framing' ? detected : selection;
  const pointerMonitor = monitorAt(frame.monitors, pointer ?? { x: 0, y: 0 });
  const rectMonitor = activeRect
    ? monitorAt(frame.monitors, { x: activeRect.left, y: activeRect.top })
    : pointerMonitor;

  // The bars that go with a selection: the toolbar, and the settings of the active tool.
  const toolbarPlacement = selection ? placeToolbar(selection, frame.monitors) : null;
  const toolbarBox = toolbarPlacement
    ? shiftBox(toolbarPlacement.box, toolbarOffset, toolbarPlacement.monitor.rect)
    : null;
  const secondaryLayout = tool ? secondaryBarLayout(tool, labelWidth) : null;
  const secondaryBox =
    toolbarPlacement && toolbarBox && secondaryLayout
      ? placeSecondaryBar({ ...toolbarPlacement, box: toolbarBox }, secondaryLayout.width)
      : null;
  const bars: WidgetBox[] = [];
  if (phase === 'selected') {
    if (toolbarBox) bars.push(toolbarBox);
    if (secondaryBox) bars.push(secondaryBox);
  }

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (phase === 'scroll') return;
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
      if (tool) return;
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

  const handleToolbarGripPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    e.preventDefault();
    dragRef.current = {
      kind: 'toolbar',
      start: toStage(e.clientX, e.clientY),
      origin: toolbarOffset,
    };
  };

  // A cursor image is sized in CSS pixels; this makes it as large as on the pointer's monitor.
  const aimCursor = crosshairCursor(pointerMonitor.scale * Math.min(stageScale.x, stageScale.y));

  return (
    <div
      data-testid="snapshot-studio-overlay"
      data-phase={phase}
      className="fixed left-0 top-0 z-[70] select-none overflow-hidden"
      style={{
        width: frame.width,
        height: frame.height,
        transform:
          stageScale.x === stageScale.y
            ? `scale(${stageScale.x})`
            : `scale(${stageScale.x}, ${stageScale.y})`,
        transformOrigin: '0 0',
        cursor: phase === 'selected' && tool ? 'not-allowed' : aimCursor,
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
          showHandles={phase === 'framing' ? detectionShowsHandles(activeRect) : !scrollLocked}
          onHandlePointerDown={phase === 'selected' || (phase === 'scroll' && !scrollLocked) ? handleHandlePointerDown : undefined}
        />
      ) : (
        <div
          data-testid="snapshot-dim-all"
          className="pointer-events-none absolute inset-0"
          style={{ backgroundColor: DIM_COLOR }}
        />
      )}

      {phase !== 'scroll' && selection && toolbarPlacement && toolbarBox && (
        <Annotator
          key={session}
          ref={annotatorRef}
          frame={frame}
          selection={selection}
          tool={tool}
          onToolChange={setTool}
          interactive={phase === 'selected'}
          toolbarBox={toolbarBox}
          secondaryBox={secondaryBox}
          secondaryLayout={secondaryLayout}
          barMonitor={toolbarPlacement.monitor}
          aimCursor={aimCursor}
          clientToStage={toStage}
          onMoveRequest={handleMoveRequest}
          onScroll={() => { setTool(null); setMosaicState({frame, regions:NO_REGIONS}); setPhase('scroll'); }}
          onMosaicChange={handleMosaicChange}
          onToolbarGripPointerDown={handleToolbarGripPointerDown}
          onClose={onClose}
          onCopied={onCopied}
          onSaved={onSaved}
          onError={onError}
        />
      )}

      {phase === 'scroll' && selection && <>
        {!scrollLocked && <div className="absolute cursor-move" style={{left:selection.left,top:selection.top,width:selection.right-selection.left,height:selection.bottom-selection.top}}
          onPointerDown={e => { if (e.button === 0) { e.stopPropagation(); handleMoveRequest(e); } }} />}
        <ScrollView key={session} frame={frame} selection={selection} setLocked={setScrollLocked} onClose={onClose} onSaved={onSaved} onCopied={onCopied}/>
      </>}

      {activeRect && (
        <SizeLabel
          rect={activeRect}
          monitor={rectMonitor}
          avoid={bars}
          onResize={
            phase === 'selected'
              ? (width, height) =>
                  setSelection((prev) => {
                    if (!prev) return prev;
                    const nextRight = Math.min(
                      bounds.right,
                      prev.left + Math.max(1, Math.round(width)),
                    );
                    const band = verticalBoundsForRect(frame.monitors, {
                      ...prev,
                      right: nextRight,
                    });
                    const limitedBounds = band
                      ? { ...bounds, bottom: Math.min(bounds.bottom, band.bottom) }
                      : bounds;
                    return resizeRectTo(prev, width, height, limitedBounds);
                  })
              : undefined
          }
        />
      )}

      {(phase === 'framing' || phase === 'selecting') && magnifierOn && pointer && (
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
