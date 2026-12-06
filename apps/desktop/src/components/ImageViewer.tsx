import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type WheelEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ViewerMenuControls, ViewerStatusItems } from './ShellSlots';
import { buildImageAssetUrl, engineClient } from '../services/engineClient';
import { getViewerState, useAppStore } from '../store/appStore';
import { registerViewerFlusher } from '../utils/viewerFlush';
import { registerViewportFitController } from '../utils/viewportFitRegistry';
import type {
  DocOpenResponse,
  ImageBgMode,
  ImageDocumentInfo,
  ImageFitKind,
  ImageSiblingItem,
  ImageTabViewState,
} from '../types/engine';

const MIN_SCALE = 0.02;
const MAX_SCALE = 16;
const MAX_VISIBLE_TILES = 36;

interface ImageViewerProps {
  tab: DocOpenResponse;
  onNavigateUri: (uri: string, fallbackUris?: string[]) => void;
}

interface TileCoord {
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

function clampScale(s: number): number {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, s));
}

function nextBgMode(cur: ImageBgMode): ImageBgMode {
  if (cur === 'checker') return 'light';
  if (cur === 'light') return 'dark';
  return 'checker';
}

function parsePersistedImageState(
  raw: Record<string, unknown> | null | undefined,
): ImageTabViewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const num = (v: unknown, def: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : def;
  const bgMode: ImageBgMode =
    raw.bgMode === 'checker' || raw.bgMode === 'light' || raw.bgMode === 'dark'
      ? raw.bgMode
      : 'checker';
  const parsedFitMode = typeof raw.fitMode === 'boolean' ? raw.fitMode : true;
  const parsedFitKind: ImageFitKind =
    raw.fitKind === 'window' || raw.fitKind === 'width' || raw.fitKind === 'custom'
      ? raw.fitKind
      : parsedFitMode
        ? 'window'
        : 'custom';
  return {
    scale: clampScale(num(raw.scale, 1)),
    tx: num(raw.tx, 450),
    ty: num(raw.ty, 310),
    rotation: num(raw.rotation, 0),
    bgMode,
    showInfo: typeof raw.showInfo === 'boolean' ? raw.showInfo : false,
    fitMode: parsedFitKind !== 'custom',
    fitKind: parsedFitKind,
  };
}

export function ImageViewer({ tab, onNavigateUri }: ImageViewerProps) {
  const { t, i18n } = useTranslation('common');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inertiaRafRef = useRef<number | null>(null);
  const dragRef = useRef<{
    active: boolean;
    lastX: number;
    lastY: number;
    vx: number;
    vy: number;
  }>({ active: false, lastX: 0, lastY: 0, vx: 0, vy: 0 });

  const savedView =
    getViewerState<ImageTabViewState>(tab.doc_id) ??
    parsePersistedImageState(tab.view_state);

  const [info, setInfo] = useState<ImageDocumentInfo | null>(null);
  const [siblings, setSiblings] = useState<ImageSiblingItem[]>([]);
  const [scale, setScale] = useState<number>(savedView?.scale ?? 1);
  const [tx, setTx] = useState<number>(savedView?.tx ?? 450);
  const [ty, setTy] = useState<number>(savedView?.ty ?? 310);
  const [rotation, setRotation] = useState<number>(savedView?.rotation ?? 0);
  const [bgMode, setBgMode] = useState<ImageBgMode>(savedView?.bgMode ?? 'checker');
  const [showInfo, setShowInfo] = useState<boolean>(savedView?.showInfo ?? false);
  const initialFitKind: ImageFitKind = savedView?.fitKind
    ? savedView.fitKind
    : savedView
      ? savedView.fitMode
        ? 'window'
        : 'custom'
      : 'window';
  const [fitKind, setFitKind] = useState<ImageFitKind>(initialFitKind);
  const fitMode = fitKind !== 'custom';
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 900, h: 620 });

  const latestRef = useRef({
    scale,
    tx,
    ty,
    rotation,
    bgMode,
    showInfo,
    fitMode,
    fitKind,
    ready: info !== null,
  });
  latestRef.current = {
    scale,
    tx,
    ty,
    rotation,
    bgMode,
    showInfo,
    fitMode,
    fitKind,
    ready: info !== null,
  };

  const stopInertia = useCallback(() => {
    if (inertiaRafRef.current !== null) {
      window.cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = null;
    }
  }, []);

  const computeFitTransform = useCallback(
    (
      docInfo: ImageDocumentInfo,
      rotDeg: number,
      stageW: number,
      stageH: number,
      kind: 'window' | 'width' = 'window',
    ) => {
      const normalized = ((rotDeg % 360) + 360) % 360;
      const rotatedSideways = normalized === 90 || normalized === 270;
      const effW = Math.max(1, rotatedSideways ? docInfo.height : docInfo.width);
      const effH = Math.max(1, rotatedSideways ? docInfo.width : docInfo.height);
      const pad = 28;
      const availW = Math.max(64, stageW - pad);
      const availH = Math.max(64, stageH - pad);
      if (kind === 'width') {
        const widthScale = clampScale(Math.min(availW / effW, 8));
        const scaledH = effH * widthScale;
        return {
          scale: widthScale,
          tx: stageW / 2,
          // Tall screenshots align cleanly to top; shorter images stay centered
          ty: scaledH > availH ? scaledH / 2 + pad / 2 : stageH / 2,
        };
      }
      const fitScale = clampScale(Math.min(availW / effW, availH / effH, 8));
      return {
        scale: fitScale,
        tx: stageW / 2,
        ty: stageH / 2,
      };
    },
    [],
  );

  const persistImageState = useCallback(async () => {
    const s = latestRef.current;
    if (!s.ready) return;
    const docId = tab.doc_id;
    const store = useAppStore.getState();
    const viewSnapshot: ImageTabViewState = {
      scale: s.scale,
      tx: s.tx,
      ty: s.ty,
      rotation: s.rotation,
      bgMode: s.bgMode,
      showInfo: s.showInfo,
      fitMode: s.fitMode,
      fitKind: s.fitKind,
    };
    store.setViewerState(docId, viewSnapshot as unknown as Record<string, unknown>);
    store.updateTabViewState(docId, viewSnapshot as unknown as Record<string, unknown>, s.scale);
    await engineClient.docSaveReadingState(
      docId,
      null,
      s.scale,
      viewSnapshot as unknown as Record<string, unknown>,
    );
  }, [tab.doc_id]);

  // Register flusher & persist tab view state cleanly when switching away or closing
  useEffect(() => {
    const unregister = registerViewerFlusher(tab.doc_id, persistImageState);
    return () => {
      stopInertia();
      unregister();
      void persistImageState();
    };
  }, [tab.doc_id, stopInertia, persistImageState]);

  // Debounced image state persistence
  useEffect(() => {
    if (!info) return;
    const timer = window.setTimeout(() => {
      void persistImageState();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [tab.doc_id, info, scale, tx, ty, rotation, bgMode, showInfo, fitMode, persistImageState]);

  // Measure viewport stage
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth || 900;
      const h = el.clientHeight || 620;
      setStageSize({ w, h });
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, []);

  // Load metadata and sorted sibling images
  useEffect(() => {
    let cancelled = false;
    async function initImage() {
      const [docInfo, rawSiblings] = await Promise.all([
        engineClient.imageGetInfo(tab.doc_id),
        engineClient.imageListSiblings(tab.doc_id),
      ]);
      if (cancelled) return;

      const collator = new Intl.Collator(i18n.language, { numeric: true, sensitivity: 'base' });
      const sorted = [...rawSiblings].sort((a, b) => collator.compare(a.display_name, b.display_name));
      setSiblings(sorted);
      setInfo(docInfo);

      const curSaved =
        getViewerState<ImageTabViewState>(tab.doc_id) ??
        parsePersistedImageState(tab.view_state);
      if (!curSaved) {
        const w = stageRef.current?.clientWidth || 900;
        const h = stageRef.current?.clientHeight || 620;
        const pref = useAppStore.getState().defaultFitMode;
        if (pref === 'actual_size') {
          setScale(1);
          setTx(w / 2);
          setTy(h / 2);
          setFitKind('custom');
        } else {
          const targetKind: 'window' | 'width' = pref === 'fit_width' ? 'width' : 'window';
          const fit = computeFitTransform(docInfo, 0, w, h, targetKind);
          setScale(fit.scale);
          setTx(fit.tx);
          setTy(fit.ty);
          setFitKind(targetKind);
        }
      }

      const idx = sorted.findIndex((s) => s.uri === tab.uri);
      if (idx >= 0) {
        const neighborIndices = [idx - 1, idx + 1, idx - 2, idx + 2].filter(
          (i) => i >= 0 && i < sorted.length && i !== idx,
        );
        const neighborUris = neighborIndices.map((i) => sorted[i].uri);
        void engineClient.imagePrefetch(neighborUris);
      }
    }
    void initImage();
    return () => {
      cancelled = true;
    };
  }, [tab.doc_id, tab.uri, i18n.language, computeFitTransform]);

  // Keep fit view aligned on container resize
  useEffect(() => {
    if (!info || fitKind === 'custom') return;
    const fit = computeFitTransform(info, rotation, stageSize.w, stageSize.h, fitKind);
    setScale(fit.scale);
    setTx(fit.tx);
    setTy(fit.ty);
  }, [info, fitKind, rotation, stageSize.w, stageSize.h, computeFitTransform]);

  const currentSiblingIndex = useMemo(
    () => siblings.findIndex((s) => s.uri === tab.uri),
    [siblings, tab.uri],
  );

  const stepSibling = useCallback(
    (delta: number) => {
      if (siblings.length <= 1 || currentSiblingIndex < 0) return;
      const ordered: string[] = [];
      for (let step = 1; step < siblings.length; step += 1) {
        const nextIdx =
          (((currentSiblingIndex + delta * step) % siblings.length) + siblings.length) %
          siblings.length;
        ordered.push(siblings[nextIdx].uri);
      }
      if (ordered.length > 1) {
        onNavigateUri(ordered[0], ordered.slice(1));
      } else if (ordered.length === 1) {
        onNavigateUri(ordered[0]);
      }
    },
    [siblings, currentSiblingIndex, onNavigateUri],
  );

  const zoomAtPoint = useCallback(
    (nextScaleRaw: number, cx: number, cy: number) => {
      stopInertia();
      const nextScale = clampScale(nextScaleRaw);
      const ratio = nextScale / Math.max(MIN_SCALE, scale);
      setFitKind('custom');
      setTx((prevTx) => cx - (cx - prevTx) * ratio);
      setTy((prevTy) => cy - (cy - prevTy) * ratio);
      setScale(nextScale);
    },
    [scale, stopInertia],
  );

  const applyFit = useCallback(() => {
    if (!info) return;
    stopInertia();
    const fit = computeFitTransform(info, rotation, stageSize.w, stageSize.h, 'window');
    setFitKind('window');
    setScale(fit.scale);
    setTx(fit.tx);
    setTy(fit.ty);
  }, [info, rotation, stageSize.w, stageSize.h, computeFitTransform, stopInertia]);

  const applyFitWidth = useCallback(() => {
    if (!info) return;
    stopInertia();
    const fit = computeFitTransform(info, rotation, stageSize.w, stageSize.h, 'width');
    setFitKind('width');
    setScale(fit.scale);
    setTx(fit.tx);
    setTy(fit.ty);
  }, [info, rotation, stageSize.w, stageSize.h, computeFitTransform, stopInertia]);

  const applyActualSize = useCallback(() => {
    stopInertia();
    setFitKind('custom');
    setScale(1);
    setTx(stageSize.w / 2);
    setTy(stageSize.h / 2);
  }, [stageSize.w, stageSize.h, stopInertia]);

  useEffect(() => {
    return registerViewportFitController(tab.doc_id, {
      fitWidth: applyFitWidth,
      fitPage: applyFit,
      actualSize: applyActualSize,
      getActiveMode: () =>
        fitKind === 'width' ? 'fit_width' : fitKind === 'window' ? 'fit_page' : 'custom',
    });
  }, [tab.doc_id, applyFitWidth, applyFit, applyActualSize, fitKind]);

  const rotateBy = useCallback(
    (deltaDeg: number) => {
      stopInertia();
      setRotation((r) => {
        const next = r + deltaDeg;
        if (info && fitKind !== 'custom') {
          const fit = computeFitTransform(info, next, stageSize.w, stageSize.h, fitKind);
          setScale(fit.scale);
          setTx(fit.tx);
          setTy(fit.ty);
        }
        return next;
      });
    },
    [info, fitKind, stageSize.w, stageSize.h, computeFitTransform, stopInertia],
  );

  // Keyboard shortcuts scoped to image viewer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepSibling(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepSibling(1);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomAtPoint(scale * 1.25, stageSize.w / 2, stageSize.h / 2);
      } else if (e.key === '-') {
        e.preventDefault();
        zoomAtPoint(scale / 1.25, stageSize.w / 2, stageSize.h / 2);
      } else if (e.key === '0') {
        e.preventDefault();
        applyFit();
      } else if (e.key === '1') {
        e.preventDefault();
        applyActualSize();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        rotateBy(e.shiftKey ? -90 : 90);
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        setShowInfo((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    stepSibling,
    zoomAtPoint,
    scale,
    stageSize.w,
    stageSize.h,
    applyFit,
    applyActualSize,
    rotateBy,
  ]);

  function handleWheel(e: WheelEvent<HTMLDivElement>) {
    e.preventDefault();
    const rect = stageRef.current?.getBoundingClientRect();
    const cx = rect ? e.clientX - rect.left : stageSize.w / 2;
    const cy = rect ? e.clientY - rect.top : stageSize.h / 2;
    const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
    zoomAtPoint(scale * factor, cx, cy);
  }

  function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    stopInertia();
    dragRef.current = {
      active: true,
      lastX: e.clientX,
      lastY: e.clientY,
      vx: 0,
      vy: 0,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.lastX;
    const dy = e.clientY - dragRef.current.lastY;
    dragRef.current.lastX = e.clientX;
    dragRef.current.lastY = e.clientY;
    dragRef.current.vx = dx;
    dragRef.current.vy = dy;
    setFitKind('custom');
    setTx((prev) => prev + dx);
    setTy((prev) => prev + dy);
  }

  function handlePointerUp() {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    let vx = dragRef.current.vx;
    let vy = dragRef.current.vy;
    if (Math.hypot(vx, vy) < 1.8) return;

    const tick = () => {
      vx *= 0.9;
      vy *= 0.9;
      if (Math.hypot(vx, vy) < 0.25) {
        inertiaRafRef.current = null;
        return;
      }
      setTx((prev) => prev + vx);
      setTy((prev) => prev + vy);
      inertiaRafRef.current = window.requestAnimationFrame(tick);
    };
    inertiaRafRef.current = window.requestAnimationFrame(tick);
  }

  const visibleTiles = useMemo<TileCoord[]>(() => {
    if (!info || !info.is_tiled) return [];
    const previewRatio = info.preview_width / Math.max(1, info.width);
    if (scale <= previewRatio * 1.15) {
      return [];
    }
    const rad = (-rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const corners: [number, number][] = [
      [0, 0],
      [stageSize.w, 0],
      [0, stageSize.h],
      [stageSize.w, stageSize.h],
    ];
    let minLx = Infinity;
    let maxLx = -Infinity;
    let minLy = Infinity;
    let maxLy = -Infinity;
    for (const [cx, cy] of corners) {
      const vx = (cx - tx) / Math.max(MIN_SCALE, scale);
      const vy = (cy - ty) / Math.max(MIN_SCALE, scale);
      const lx = vx * cos - vy * sin + info.width / 2;
      const ly = vx * sin + vy * cos + info.height / 2;
      minLx = Math.min(minLx, lx);
      maxLx = Math.max(maxLx, lx);
      minLy = Math.min(minLy, ly);
      maxLy = Math.max(maxLy, ly);
    }

    const clampedMinX = Math.max(0, Math.min(info.width - 1, minLx));
    const clampedMaxX = Math.max(0, Math.min(info.width, maxLx));
    const clampedMinY = Math.max(0, Math.min(info.height - 1, minLy));
    const clampedMaxY = Math.max(0, Math.min(info.height, maxLy));
    if (clampedMaxX <= clampedMinX || clampedMaxY <= clampedMinY) return [];

    const ts = Math.max(1, info.tile_size);
    const tx0 = Math.max(0, Math.floor(clampedMinX / ts));
    const tx1 = Math.min(info.tile_cols - 1, Math.floor(Math.max(0, clampedMaxX - 1) / ts));
    const ty0 = Math.max(0, Math.floor(clampedMinY / ts));
    const ty1 = Math.min(info.tile_rows - 1, Math.floor(Math.max(0, clampedMaxY - 1) / ts));

    const cols = Math.max(0, tx1 - tx0 + 1);
    const rows = Math.max(0, ty1 - ty0 + 1);
    if (cols * rows > MAX_VISIBLE_TILES) return [];

    const out: TileCoord[] = [];
    for (let y = ty0; y <= ty1; y += 1) {
      for (let x = tx0; x <= tx1; x += 1) {
        const left = x * ts;
        const top = y * ts;
        out.push({
          x,
          y,
          left,
          top,
          width: Math.min(ts, info.width - left),
          height: Math.min(ts, info.height - top),
        });
      }
    }
    return out;
  }, [info, scale, tx, ty, rotation, stageSize.w, stageSize.h]);

  const bgClass =
    bgMode === 'checker'
      ? 'ov-checkerboard'
      : bgMode === 'light'
        ? 'bg-neutral-100'
        : 'bg-neutral-900';

  const bgLabelKey =
    bgMode === 'checker'
      ? 'image_viewer.bg_checker'
      : bgMode === 'light'
        ? 'image_viewer.bg_light'
        : 'image_viewer.bg_dark';

  const zoomPercent = Math.round(scale * 100);
  const formattedSize = info ? new Intl.NumberFormat(i18n.language).format(info.file_size) : '—';
  const cameraSummary = info
    ? [info.exif.camera_make, info.exif.camera_model].filter(Boolean).join(' ')
    : '';
  const exposureSummary = info
    ? [
        info.exif.focal_length,
        info.exif.f_number,
        info.exif.exposure_time,
        info.exif.iso ? `ISO ${info.exif.iso}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  const baseSrc = info
    ? buildImageAssetUrl(tab.doc_id, info.is_tiled ? 'preview' : 'raw')
    : '';

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Main Viewport + Collapsible EXIF Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={stageRef}
          data-testid="image-stage"
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDoubleClick={applyFit}
          className={`relative min-h-0 flex-1 cursor-grab overflow-hidden select-none active:cursor-grabbing ${bgClass}`}
        >
          {!info ? (
            <div className="flex h-full items-center justify-center text-sm text-[var(--ov-muted)]">
              {t('image_viewer.loading')}
            </div>
          ) : (
            <div
              data-testid="image-transform-layer"
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: `${info.width}px`,
                height: `${info.height}px`,
                transformOrigin: 'center center',
                transform: `translate3d(${tx - info.width / 2}px, ${ty - info.height / 2}px, 0) scale(${scale}) rotate(${rotation}deg)`,
                willChange: 'transform',
              }}
            >
              <img
                src={baseSrc}
                alt={tab.metadata.title}
                draggable={false}
                className="block h-full w-full select-none object-fill"
                style={info.is_tiled ? { imageRendering: 'auto' } : undefined}
              />
              {visibleTiles.map((tile) => (
                <img
                  key={`${tile.x}-${tile.y}`}
                  data-testid={`image-tile-${tile.x}-${tile.y}`}
                  src={buildImageAssetUrl(tab.doc_id, `tile/0/${tile.x}/${tile.y}`)}
                  alt=""
                  draggable={false}
                  style={{
                    position: 'absolute',
                    left: `${tile.left}px`,
                    top: `${tile.top}px`,
                    width: `${tile.width}px`,
                    height: `${tile.height}px`,
                  }}
                />
              ))}
            </div>
          )}
        </div>

        {showInfo && info && (
          <aside
            data-testid="image-exif-sidebar"
            className="w-72 shrink-0 overflow-auto border-s border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-4 text-xs"
          >
            <h2 className="mb-3 text-xs font-medium text-[var(--ov-muted)]">
              {t('image_viewer.meta_heading')}
            </h2>
            <dl className="flex flex-col divide-y divide-[var(--ov-border-subtle)]">
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_dimensions')}</dt>
                <dd className="ov-num font-mono text-end">
                  {info.width} × {info.height}
                </dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_format')}</dt>
                <dd className="font-mono text-end">{info.format}</dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_color')}</dt>
                <dd className="font-mono text-end">{info.color_space}</dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_size')}</dt>
                <dd className="ov-num font-mono text-end">{formattedSize}</dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_orientation')}</dt>
                <dd className="ov-num font-mono text-end">{info.exif.orientation}</dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_camera')}</dt>
                <dd className="text-end">{cameraSummary || t('image_viewer.meta_none')}</dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_date')}</dt>
                <dd className="ov-num font-mono text-end">
                  {info.exif.date_time ?? t('image_viewer.meta_none')}
                </dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_exposure')}</dt>
                <dd className="ov-num font-mono text-end">
                  {exposureSummary || t('image_viewer.meta_none')}
                </dd>
              </div>
            </dl>
          </aside>
        )}
      </div>

      {/* Document-Specific Menu Bar Controls */}
      <ViewerMenuControls>
        <div className="ov-segmented">
          <button
            type="button"
            disabled={siblings.length <= 1}
            onClick={() => stepSibling(-1)}
            className="ov-seg-item disabled:opacity-40"
          >
            {t('image_viewer.prev')}
          </button>
          <span className="ov-num px-1.5 font-mono text-[11px] text-[var(--ov-muted)]">
            {siblings.length > 0 && currentSiblingIndex >= 0
              ? t('image_viewer.sibling_counter', {
                  current: currentSiblingIndex + 1,
                  total: siblings.length,
                })
              : '—'}
          </span>
          <button
            type="button"
            disabled={siblings.length <= 1}
            onClick={() => stepSibling(1)}
            className="ov-seg-item disabled:opacity-40"
          >
            {t('image_viewer.next')}
          </button>
        </div>

        <div className="ov-divider" />

        <div className="ov-segmented">
          <button
            type="button"
            aria-label={t('image_viewer.zoom_out')}
            onClick={() => zoomAtPoint(scale / 1.25, stageSize.w / 2, stageSize.h / 2)}
            className="ov-seg-item"
          >
            -
          </button>
          <span className="ov-num min-w-11 text-center font-mono text-[11px] text-[var(--ov-fg)]">
            {t('image_viewer.zoom_percent', { zoom: zoomPercent })}
          </span>
          <button
            type="button"
            aria-label={t('image_viewer.zoom_in')}
            onClick={() => zoomAtPoint(scale * 1.25, stageSize.w / 2, stageSize.h / 2)}
            className="ov-seg-item"
          >
            +
          </button>
        </div>

        <button type="button" onClick={applyActualSize} className="ov-btn-ghost">
          {t('image_viewer.actual_size')}
        </button>
        <button
          type="button"
          data-testid="image-fit-width-btn"
          onClick={applyFitWidth}
          className={`ov-btn-ghost ${fitKind === 'width' ? 'ov-btn-ghost-active' : ''}`}
        >
          {t('image_viewer.fit_width')}
        </button>
        <button
          type="button"
          onClick={applyFit}
          className={`ov-btn-ghost ${fitKind === 'window' ? 'ov-btn-ghost-active' : ''}`}
        >
          {t('image_viewer.fit_window')}
        </button>

        <div className="ov-divider" />

        <button type="button" onClick={() => rotateBy(-90)} className="ov-btn-ghost">
          {t('image_viewer.rotate_ccw')}
        </button>
        <button type="button" onClick={() => rotateBy(90)} className="ov-btn-ghost">
          {t('image_viewer.rotate_cw')}
        </button>
        <button
          type="button"
          onClick={() => setBgMode((m) => nextBgMode(m))}
          className="ov-btn-ghost"
        >
          {t(bgLabelKey)}
        </button>

        <div className="ov-divider" />

        <button
          type="button"
          onClick={() => setShowInfo((v) => !v)}
          className={`ov-btn-ghost ${showInfo ? 'ov-btn-ghost-active' : ''}`}
        >
          {t('image_viewer.info_toggle')}
        </button>
      </ViewerMenuControls>

      {/* Document-Specific Bottom Status Items */}
      <ViewerStatusItems>
        {info?.is_tiled && (
          <span className="rounded-full bg-[var(--ov-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--ov-fg)]">
            {t('image_viewer.tiled_badge')}
          </span>
        )}
        {info?.is_animated && (
          <span className="rounded-full border border-[var(--ov-border)] px-2 py-0.5 text-[10px]">
            {t('image_viewer.animated_badge')}
          </span>
        )}
        {info?.is_svg && (
          <span className="rounded-full border border-[var(--ov-border)] px-2 py-0.5 text-[10px]">
            {t('image_viewer.svg_badge')}
          </span>
        )}
        {info && (
          <span className="ov-num font-mono text-[11px]">
            {info.width} × {info.height} · {info.format}
          </span>
        )}
      </ViewerStatusItems>
    </div>
  );
}
