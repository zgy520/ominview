import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
  type WheelEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconChevronLeft,
  IconChevronRight,
  IconFilmstrip,
  IconFitPage,
  IconFitWidth,
  IconInfo,
  IconRotateCcw,
  IconRotateCw,
} from './Icons';
import { ViewerMenuControls, ViewerStatusItems } from './ShellSlots';
import { ImageExifSidebar } from './image/ImageExifSidebar';
import { ImageFilmstrip } from './image/ImageFilmstrip';
import { ImageMinimap } from './image/ImageMinimap';
import { ImageViewMenu } from './image/ImageViewMenu';
import {
  MAX_IMAGE_SCALE,
  MIN_IMAGE_SCALE,
  ZOOM_PRESETS,
  canImagePan,
  clampImagePan,
  clampImageScale,
  computeImageFitTransform,
  computeVisibleImageTiles,
  computeWheelZoomFactor,
  parsePersistedImageState,
  resolveStageBackdropStyle,
  shouldRenderCheckerboard,
} from './image/imageGeometry';
import { useImageSessionPrefs } from './image/imageSessionPrefs';
import { buildImageAssetUrl, engineClient } from '../services/engineClient';
import { getViewerState, useAppStore } from '../store/appStore';
import { registerViewerFlusher } from '../utils/viewerFlush';
import { registerViewportFitController } from '../utils/viewportFitRegistry';
import type {
  DocOpenResponse,
  ImageCheckerMode,
  ImageDocumentInfo,
  ImageFitKind,
  ImageSiblingItem,
  ImageTabViewState,
} from '../types/engine';

interface ImageViewerProps {
  tab: DocOpenResponse;
  onNavigateUri: (uri: string, fallbackUris?: string[]) => void;
}

function nextCheckerMode(cur: ImageCheckerMode): ImageCheckerMode {
  if (cur === 'auto') return 'on';
  if (cur === 'on') return 'off';
  return 'auto';
}

export function ImageViewer({ tab, onNavigateUri }: ImageViewerProps) {
  const { t, i18n } = useTranslation('common');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const baseImgRef = useRef<HTMLImageElement | null>(null);
  const zoomMenuRef = useRef<HTMLDivElement | null>(null);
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
  const [flipH, setFlipH] = useState<boolean>(savedView?.flipH ?? false);
  const [flipV, setFlipV] = useState<boolean>(savedView?.flipV ?? false);
  const stageBg = useImageSessionPrefs((s) => s.stageBg);
  const setStageBg = useImageSessionPrefs((s) => s.setStageBg);
  const checkerMode = useImageSessionPrefs((s) => s.checkerMode);
  const setCheckerMode = useImageSessionPrefs((s) => s.setCheckerMode);
  const [pixelated, setPixelated] = useState<boolean>(savedView?.pixelated ?? false);
  const showFilmstrip = useImageSessionPrefs((s) => s.filmstripOpen);
  const setShowFilmstrip = useImageSessionPrefs((s) => s.setFilmstripOpen);
  const showInfo = useImageSessionPrefs((s) => s.infoOpen);
  const setShowInfo = useImageSessionPrefs((s) => s.setInfoOpen);
  const [zoomMenuOpen, setZoomMenuOpen] = useState<boolean>(false);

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
    flipH,
    flipV,
    stageBg,
    checkerMode,
    pixelated,
    showFilmstrip,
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
    flipH,
    flipV,
    stageBg,
    checkerMode,
    pixelated,
    showFilmstrip,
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
      flipH: s.flipH,
      flipV: s.flipV,
      stageBg: s.stageBg,
      checkerMode: s.checkerMode,
      pixelated: s.pixelated,
      showFilmstrip: s.showFilmstrip,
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

  useEffect(() => {
    const unregister = registerViewerFlusher(tab.doc_id, persistImageState);
    return () => {
      stopInertia();
      unregister();
      void persistImageState();
    };
  }, [tab.doc_id, stopInertia, persistImageState]);

  useEffect(() => {
    if (!info) return;
    const timer = window.setTimeout(() => {
      void persistImageState();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    tab.doc_id,
    info,
    scale,
    tx,
    ty,
    rotation,
    flipH,
    flipV,
    stageBg,
    checkerMode,
    pixelated,
    showFilmstrip,
    showInfo,
    fitMode,
    persistImageState,
  ]);

  useEffect(() => {
    if (!zoomMenuOpen) return;
    const onPointerDown = (e: globalThis.PointerEvent) => {
      if (zoomMenuRef.current && !zoomMenuRef.current.contains(e.target as Node)) {
        setZoomMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [zoomMenuOpen]);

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
          const fit = computeImageFitTransform(docInfo, 0, w, h, targetKind);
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
  }, [tab.doc_id, tab.uri, i18n.language]);

  useEffect(() => {
    if (!info || fitKind === 'custom') return;
    const fit = computeImageFitTransform(info, rotation, stageSize.w, stageSize.h, fitKind);
    setScale(fit.scale);
    setTx(fit.tx);
    setTy(fit.ty);
  }, [info, fitKind, rotation, stageSize.w, stageSize.h]);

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

  const selectSiblingUri = useCallback(
    (targetUri: string) => {
      const others = siblings.filter((s) => s.uri !== targetUri && s.uri !== tab.uri).map((s) => s.uri);
      onNavigateUri(targetUri, others.slice(0, 3));
    },
    [siblings, tab.uri, onNavigateUri],
  );

  const zoomAtPoint = useCallback(
    (nextScaleRaw: number, cx: number, cy: number) => {
      stopInertia();
      const nextScale = clampImageScale(nextScaleRaw);
      const ratio = nextScale / Math.max(MIN_IMAGE_SCALE, scale);
      const rawTx = cx - (cx - tx) * ratio;
      const rawTy = cy - (cy - ty) * ratio;
      const clamped = clampImagePan(rawTx, rawTy, nextScale, info, rotation, stageSize.w, stageSize.h);
      setFitKind('custom');
      setTx(clamped.tx);
      setTy(clamped.ty);
      setScale(nextScale);
    },
    [scale, tx, ty, info, rotation, stageSize.w, stageSize.h, stopInertia],
  );

  const applyFit = useCallback(() => {
    if (!info) return;
    stopInertia();
    const fit = computeImageFitTransform(info, rotation, stageSize.w, stageSize.h, 'window');
    setFitKind('window');
    setScale(fit.scale);
    setTx(fit.tx);
    setTy(fit.ty);
  }, [info, rotation, stageSize.w, stageSize.h, stopInertia]);

  const applyFitWidth = useCallback(() => {
    if (!info) return;
    stopInertia();
    const fit = computeImageFitTransform(info, rotation, stageSize.w, stageSize.h, 'width');
    setFitKind('width');
    setScale(fit.scale);
    setTx(fit.tx);
    setTy(fit.ty);
  }, [info, rotation, stageSize.w, stageSize.h, stopInertia]);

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
          const fit = computeImageFitTransform(info, next, stageSize.w, stageSize.h, fitKind);
          setScale(fit.scale);
          setTx(fit.tx);
          setTy(fit.ty);
        }
        return next;
      });
    },
    [info, fitKind, stageSize.w, stageSize.h, stopInertia],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) {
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
      } else if (e.key === '0' || e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        applyFit();
      } else if (e.key === '1') {
        e.preventDefault();
        applyActualSize();
      } else if (e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        applyFitWidth();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        rotateBy(e.shiftKey ? -90 : 90);
      } else if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        setFlipH((v) => !v);
      } else if (e.key === 'v' || e.key === 'V') {
        e.preventDefault();
        setFlipV((v) => !v);
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        setCheckerMode(nextCheckerMode(checkerMode));
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        setPixelated((v) => !v);
      } else if (e.key === 'g' || e.key === 'G') {
        if (siblings.length > 1) {
          e.preventDefault();
          setShowFilmstrip(!showFilmstrip);
        }
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        setShowInfo(!showInfo);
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
    applyFitWidth,
    applyActualSize,
    rotateBy,
    siblings.length,
    checkerMode,
    showFilmstrip,
    showInfo,
    setCheckerMode,
    setShowFilmstrip,
    setShowInfo,
  ]);

  function handleWheel(e: WheelEvent<HTMLDivElement>) {
    e.preventDefault();
    const rect = stageRef.current?.getBoundingClientRect();
    const cx = rect ? e.clientX - rect.left : stageSize.w / 2;
    const cy = rect ? e.clientY - rect.top : stageSize.h / 2;
    const factor = computeWheelZoomFactor(e.deltaY, e.ctrlKey);
    zoomAtPoint(scale * factor, cx, cy);
  }

  function handleDoubleClick(e: ReactMouseEvent<HTMLDivElement>) {
    if (!info) return;
    if (fitKind === 'window') {
      const rect = stageRef.current?.getBoundingClientRect();
      const cx = rect ? e.clientX - rect.left : stageSize.w / 2;
      const cy = rect ? e.clientY - rect.top : stageSize.h / 2;
      if (Math.abs(scale - 1) > 0.05) {
        zoomAtPoint(1, cx, cy);
        return;
      }
    }
    applyFit();
  }

  function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !panCaps.any) return;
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
    if (!dragRef.current.active || !panCaps.any) return;
    const dx = panCaps.x ? e.clientX - dragRef.current.lastX : 0;
    const dy = panCaps.y ? e.clientY - dragRef.current.lastY : 0;
    dragRef.current.lastX = e.clientX;
    dragRef.current.lastY = e.clientY;
    dragRef.current.vx = dx;
    dragRef.current.vy = dy;
    setFitKind('custom');
    setTx((prevTx) => {
      const next = prevTx + dx;
      return clampImagePan(next, ty, scale, info, rotation, stageSize.w, stageSize.h).tx;
    });
    setTy((prevTy) => {
      const next = prevTy + dy;
      return clampImagePan(tx, next, scale, info, rotation, stageSize.w, stageSize.h).ty;
    });
  }

  function handlePointerUp() {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    if (!panCaps.any) return;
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
      setTx((prevTx) =>
        clampImagePan(prevTx + vx, latestRef.current.ty, latestRef.current.scale, info, latestRef.current.rotation, stageSize.w, stageSize.h).tx,
      );
      setTy((prevTy) =>
        clampImagePan(latestRef.current.tx, prevTy + vy, latestRef.current.scale, info, latestRef.current.rotation, stageSize.w, stageSize.h).ty,
      );
      inertiaRafRef.current = window.requestAnimationFrame(tick);
    };
    inertiaRafRef.current = window.requestAnimationFrame(tick);
  }

  const panCaps = canImagePan(info, scale, rotation, stageSize.w, stageSize.h);

  const visibleTiles = useMemo(
    () => computeVisibleImageTiles(info, scale, tx, ty, rotation, stageSize.w, stageSize.h),
    [info, scale, tx, ty, rotation, stageSize.w, stageSize.h],
  );

  const backdropStyle = resolveStageBackdropStyle(stageBg);
  const showChecker = shouldRenderCheckerboard(checkerMode, info);
  const screenConstantCheckerPx = Math.max(2, 14 / Math.max(MIN_IMAGE_SCALE, scale));

  const zoomPercent = Math.round(scale * 100);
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

  const svgRasterFactor =
    info?.is_svg && scale > 1
      ? Math.min(8, Math.max(1, Math.ceil(scale * (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1))))
      : 1;

  const imgStyle: CSSProperties = {
    imageOrientation: 'from-image',
    imageRendering: pixelated ? 'pixelated' : 'auto',
  };

  const layerStyle: CSSProperties & { '--ov-checker-size'?: string } = {
    position: 'absolute',
    left: 0,
    top: 0,
    width: info ? `${info.width}px` : undefined,
    height: info ? `${info.height}px` : undefined,
    transformOrigin: 'center center',
    transform: info
      ? `translate3d(${tx - info.width / 2}px, ${ty - info.height / 2}px, 0) scale(${scale}) rotate(${rotation}deg) scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`
      : undefined,
    willChange: 'transform',
    '--ov-checker-size': `${screenConstantCheckerPx}px`,
  };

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
          onDoubleClick={handleDoubleClick}
          style={{ backgroundColor: backdropStyle.backgroundColor }}
          className={`group relative min-h-0 flex-1 overflow-hidden select-none transition-colors duration-150 ${
            panCaps.any ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'
          }`}
        >
          {!info ? (
            <div className="flex h-full items-center justify-center text-sm text-[var(--ov-muted)]">
              {t('image_viewer.loading')}
            </div>
          ) : (
            <div
              data-testid="image-transform-layer"
              className={`ov-image-frame ${showChecker ? 'ov-checkerboard' : ''}`}
              style={layerStyle}
            >
              {svgRasterFactor > 1 ? (
                <div
                  style={{
                    width: `${info.width * svgRasterFactor}px`,
                    height: `${info.height * svgRasterFactor}px`,
                    transform: `scale(${1 / svgRasterFactor})`,
                    transformOrigin: '0 0',
                  }}
                >
                  <img
                    ref={baseImgRef}
                    src={baseSrc}
                    alt={tab.metadata.title}
                    crossOrigin="anonymous"
                    draggable={false}
                    className="block h-full w-full select-none object-contain"
                    style={imgStyle}
                  />
                </div>
              ) : (
                <img
                  ref={baseImgRef}
                  src={baseSrc}
                  alt={tab.metadata.title}
                  crossOrigin="anonymous"
                  draggable={false}
                  className="block h-full w-full select-none object-contain"
                  style={imgStyle}
                />
              )}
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
                    imageRendering: pixelated ? 'pixelated' : 'auto',
                  }}
                />
              ))}
            </div>
          )}

          {info && siblings.length > 1 && (
            <>
              <button
                type="button"
                data-testid="image-stage-prev"
                aria-label={t('image_viewer.prev')}
                title={`${t('image_viewer.prev')} (←)`}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={() => stepSibling(-1)}
                className="absolute start-3 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white opacity-0 shadow-md backdrop-blur-sm transition-opacity duration-150 hover:bg-black/65 focus-visible:opacity-100 group-hover:opacity-100"
              >
                <IconChevronLeft size={16} />
              </button>
              <button
                type="button"
                data-testid="image-stage-next"
                aria-label={t('image_viewer.next')}
                title={`${t('image_viewer.next')} (→)`}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={() => stepSibling(1)}
                className="absolute end-3 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white opacity-0 shadow-md backdrop-blur-sm transition-opacity duration-150 hover:bg-black/65 focus-visible:opacity-100 group-hover:opacity-100"
              >
                <IconChevronRight size={16} />
              </button>
            </>
          )}

          {info && (
            <ImageMinimap
              src={baseSrc}
              info={info}
              scale={scale}
              tx={tx}
              ty={ty}
              rotation={rotation}
              flipH={flipH}
              flipV={flipV}
              stageW={stageSize.w}
              stageH={stageSize.h}
              onPanToImagePoint={(nextTx, nextTy) => {
                stopInertia();
                const clamped = clampImagePan(
                  nextTx,
                  nextTy,
                  scale,
                  info,
                  rotation,
                  stageSize.w,
                  stageSize.h,
                );
                setFitKind('custom');
                setTx(clamped.tx);
                setTy(clamped.ty);
              }}
            />
          )}
        </div>

        {showInfo && info && (
          <ImageExifSidebar
            info={info}
            imageElement={baseImgRef.current}
            imageSrc={baseSrc}
          />
        )}
      </div>

      {showFilmstrip && siblings.length > 1 && (
        <ImageFilmstrip
          docId={tab.doc_id}
          currentUri={tab.uri}
          siblings={siblings}
          onSelectUri={selectSiblingUri}
        />
      )}

      {/* Document-Specific Menu Bar Controls (Classic Icon-Driven Layout) */}
      <ViewerMenuControls>
        {siblings.length > 1 && (
          <>
            <div className="ov-segmented shrink-0">
              <button
                type="button"
                aria-label={t('image_viewer.prev')}
                title={`${t('image_viewer.prev')} (←)`}
                onClick={() => stepSibling(-1)}
                className="ov-seg-item px-1.5"
              >
                <IconChevronLeft size={13} />
              </button>
              <span className="ov-num px-1.5 font-mono text-[11px] text-[var(--ov-muted)]">
                {currentSiblingIndex >= 0
                  ? t('image_viewer.sibling_counter', {
                      current: currentSiblingIndex + 1,
                      total: siblings.length,
                    })
                  : '—'}
              </span>
              <button
                type="button"
                aria-label={t('image_viewer.next')}
                title={`${t('image_viewer.next')} (→)`}
                onClick={() => stepSibling(1)}
                className="ov-seg-item px-1.5"
              >
                <IconChevronRight size={13} />
              </button>
            </div>

            <button
              type="button"
              data-testid="image-filmstrip-toggle"
              aria-label={t('image_viewer.filmstrip_toggle')}
              title={`${t('image_viewer.filmstrip_toggle')} (G)`}
              onClick={() => setShowFilmstrip(!showFilmstrip)}
              className={`ov-btn-ghost shrink-0 px-2 ${showFilmstrip ? 'ov-btn-ghost-active' : ''}`}
            >
              <IconFilmstrip size={14} />
            </button>

            <div className="ov-divider shrink-0" />
          </>
        )}

        {/* Zoom Stepper + Unified Fit/Preset Popover */}
        <div ref={zoomMenuRef} className="relative inline-flex shrink-0 items-center">
          <div className="ov-segmented">
            <button
              type="button"
              aria-label={t('image_viewer.zoom_out')}
              title={`${t('image_viewer.zoom_out')} (-)`}
              onClick={() => zoomAtPoint(scale / 1.25, stageSize.w / 2, stageSize.h / 2)}
              className="ov-seg-item"
            >
              -
            </button>
            <button
              type="button"
              data-testid="image-zoom-preset-btn"
              aria-expanded={zoomMenuOpen}
              onClick={() => setZoomMenuOpen((v) => !v)}
              className="ov-seg-item ov-num min-w-13 justify-center gap-0.5 font-mono text-[11px] text-[var(--ov-fg)]"
            >
              <span>{t('image_viewer.zoom_percent', { zoom: zoomPercent })}</span>
              <span aria-hidden="true" className="text-[9px] text-[var(--ov-muted)]">
                ▾
              </span>
            </button>
            <button
              type="button"
              aria-label={t('image_viewer.zoom_in')}
              title={`${t('image_viewer.zoom_in')} (+)`}
              onClick={() => zoomAtPoint(scale * 1.25, stageSize.w / 2, stageSize.h / 2)}
              className="ov-seg-item"
            >
              +
            </button>
          </div>

          {zoomMenuOpen && (
            <div
              role="menu"
              data-testid="image-zoom-preset-menu"
              className="ov-popover absolute end-0 top-full z-40 mt-1.5 flex w-44 flex-col gap-0.5 rounded-lg p-1 text-xs text-[var(--ov-popover-fg)]"
            >
              <button
                type="button"
                onClick={() => {
                  applyFit();
                  setZoomMenuOpen(false);
                }}
                className={`flex items-center justify-between rounded-md px-2 py-1 text-start hover:bg-[var(--ov-popover-hover)] ${
                  fitKind === 'window' ? 'bg-[var(--ov-accent-soft)] font-medium' : ''
                }`}
              >
                <span>{t('image_viewer.fit_window')}</span>
                <kbd className="ov-kbd">F</kbd>
              </button>
              <button
                type="button"
                onClick={() => {
                  applyFitWidth();
                  setZoomMenuOpen(false);
                }}
                className={`flex items-center justify-between rounded-md px-2 py-1 text-start hover:bg-[var(--ov-popover-hover)] ${
                  fitKind === 'width' ? 'bg-[var(--ov-accent-soft)] font-medium' : ''
                }`}
              >
                <span>{t('image_viewer.fit_width')}</span>
                <kbd className="ov-kbd">W</kbd>
              </button>
              <button
                type="button"
                data-testid="image-actual-size-menu-btn"
                onClick={() => {
                  applyActualSize();
                  setZoomMenuOpen(false);
                }}
                className={`flex items-center justify-between rounded-md px-2 py-1 text-start hover:bg-[var(--ov-popover-hover)] ${
                  fitKind === 'custom' && Math.abs(scale - 1) < 0.02
                    ? 'bg-[var(--ov-accent-soft)] font-medium'
                    : ''
                }`}
              >
                <span>{t('image_viewer.actual_size')}</span>
                <kbd className="ov-kbd">1</kbd>
              </button>
              <div className="my-0.5 h-px bg-[var(--ov-border-subtle)]" />
              <div className="grid grid-cols-3 gap-0.5 p-0.5">
                {ZOOM_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      zoomAtPoint(
                        Math.min(MAX_IMAGE_SCALE, preset),
                        stageSize.w / 2,
                        stageSize.h / 2,
                      );
                      setZoomMenuOpen(false);
                    }}
                    className={`ov-num rounded px-1.5 py-1 text-center font-mono text-[11px] hover:bg-[var(--ov-popover-hover)] ${
                      Math.abs(scale - preset) < 0.03 ? 'bg-[var(--ov-accent-soft)] font-semibold' : ''
                    }`}
                  >
                    {t('image_viewer.zoom_percent', { zoom: Math.round(preset * 100) })}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Single Quick-Fit Toggle (matches PdfViewer: Fit Width <-> Fit Window; presets inside 100% menu) */}
        <button
          type="button"
          data-testid="image-fit-width-btn"
          aria-label={
            fitKind === 'window'
              ? t('image_viewer.fit_width')
              : t('image_viewer.fit_window')
          }
          title={
            fitKind === 'window'
              ? `${t('image_viewer.fit_width')} (W)`
              : `${t('image_viewer.fit_window')} (0 / F)`
          }
          onClick={() => {
            if (fitKind === 'window') {
              applyFitWidth();
            } else {
              applyFit();
            }
          }}
          className={`ov-btn-ghost shrink-0 px-2 ${
            fitKind === 'width' ? 'ov-btn-ghost-active' : ''
          }`}
        >
          {fitKind === 'custom' ? <IconFitPage size={14} /> : <IconFitWidth size={14} />}
        </button>

        <div className="ov-divider shrink-0" />

        {/* Icon-Only Rotate Pair */}
        <button
          type="button"
          aria-label={t('image_viewer.rotate_ccw')}
          title={`${t('image_viewer.rotate_ccw')} (Shift+R)`}
          onClick={() => rotateBy(-90)}
          className="ov-btn-ghost shrink-0 px-2"
        >
          <IconRotateCcw size={14} />
        </button>
        <button
          type="button"
          aria-label={t('image_viewer.rotate_cw')}
          title={`${t('image_viewer.rotate_cw')} (R)`}
          onClick={() => rotateBy(90)}
          className="ov-btn-ghost shrink-0 px-2"
        >
          <IconRotateCw size={14} />
        </button>

        <div className="ov-divider shrink-0" />

        {/* Unified Backdrop / Transparency / Adjustments Menu + Info Inspector */}
        <ImageViewMenu
          stageBg={stageBg}
          checkerMode={checkerMode}
          hasAlpha={Boolean(info?.has_alpha || info?.is_svg)}
          flipH={flipH}
          flipV={flipV}
          pixelated={pixelated}
          onChangeStageBg={setStageBg}
          onChangeCheckerMode={setCheckerMode}
          onToggleFlipH={() => setFlipH((v) => !v)}
          onToggleFlipV={() => setFlipV((v) => !v)}
          onTogglePixelated={() => setPixelated((v) => !v)}
        />

        <button
          type="button"
          aria-label={t('image_viewer.info_toggle')}
          title={`${t('image_viewer.info_toggle')} (I)`}
          onClick={() => setShowInfo(!showInfo)}
          className={`ov-btn-ghost shrink-0 px-2 ${showInfo ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconInfo size={14} />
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
        {info?.has_alpha && !info.is_svg && (
          <span className="rounded-full border border-[var(--ov-border)] px-2 py-0.5 text-[10px]">
            {t('image_viewer.alpha_badge')}
          </span>
        )}
        {exposureSummary && (
          <span className="ov-num hidden font-mono text-[11px] text-[var(--ov-muted)] sm:inline">
            {exposureSummary}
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
