import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { buildPdfPageAssetUrl, engineClient } from '../../services/engineClient';
import type { ThemeId } from '../../store/appStore';
import type { PdfPaperToneMode } from '../../types/pdf';
import type {
  PdfContentBox,
  PdfPageAnnotation,
  PdfPageLink,
  PdfPageMetric,
  PdfRenderCrop,
  PdfSearchMatchRect,
  PdfTextSpan,
} from '../../types/engine';
import {
  computeCropRenderScale,
  computeFullPageRenderScale,
  getDevicePixelRatioSafe,
  getRotatedPageCssSize,
  normalizeRotation,
  shouldUseCropRendering,
  transformRectForRotation,
  type PdfRotation,
} from './pdfGeometry';
import { measureSpanScaleX, resolvePdfPaperVisual } from './pdfReadingHelpers';

export interface PdfSurfaceHighlightRect {
  rect: PdfSearchMatchRect;
  active: boolean;
}

export interface PdfPageSurfaceProps {
  docId: number;
  metric: PdfPageMetric;
  zoom: number;
  rotation: PdfRotation;
  handMode: boolean;
  disableTextSelection?: boolean;
  paperTone: PdfPaperToneMode;
  theme: ThemeId;
  contentBox: PdfContentBox | null;
  viewportCrop: PdfRenderCrop | null;
  nextReqId?: () => number;
  highlights: PdfSurfaceHighlightRect[];
  landingFlashY?: number | null;
  pageLabel: string;
  onSelectionContextMenu?: (e: ReactMouseEvent<HTMLDivElement>, pageIndex: number) => void;
  onInternalLinkClick?: (targetPageIndex: number, targetNormY?: number | null) => void;
  onInternalLinkHover?: (
    targetPageIndex: number,
    targetNormY: number | null,
    clientX: number,
    clientY: number,
    linkLabel?: string | null,
  ) => void;
  onInternalLinkLeave?: () => void;
  onExternalLinkClick?: (uri: string) => void;
}

interface CropLayerFrame {
  src: string;
  crop: PdfRenderCrop;
}

function formatAnnotDate(raw: string | null | undefined, locale: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(trimmed);
  if (!m) return trimmed;
  const year = Number(m[1]);
  const month = Number(m[2] ?? '1') - 1;
  const day = Number(m[3] ?? '1');
  const hour = Number(m[4] ?? '0');
  const minute = Number(m[5] ?? '0');
  const dt = new Date(year, month, day, hour, minute);
  if (Number.isNaN(dt.getTime())) return trimmed;
  try {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: m[4] ? '2-digit' : undefined,
      minute: m[5] ? '2-digit' : undefined,
    }).format(dt);
  } catch {
    return trimmed;
  }
}

export const PdfPageSurface = memo(function PdfPageSurface({
  docId,
  metric,
  zoom,
  rotation,
  handMode,
  disableTextSelection = false,
  paperTone,
  theme,
  contentBox,
  viewportCrop,
  highlights,
  landingFlashY = null,
  pageLabel,
  onSelectionContextMenu,
  onInternalLinkClick,
  onInternalLinkHover,
  onInternalLinkLeave,
  onExternalLinkClick,
}: PdfPageSurfaceProps) {
  const { t, i18n } = useTranslation('common');
  const { widthPx: fullWidthPx, heightPx: fullHeightPx } = getRotatedPageCssSize(
    metric,
    zoom,
    rotation,
  );
  const rotatedTrimBox = useMemo(
    () => (contentBox ? transformRectForRotation(contentBox, rotation) : null),
    [contentBox, rotation],
  );
  const outerWidthPx = rotatedTrimBox
    ? Math.max(120, Math.round(fullWidthPx * rotatedTrimBox.w))
    : fullWidthPx;
  const outerHeightPx = rotatedTrimBox
    ? Math.max(120, Math.round(fullHeightPx * rotatedTrimBox.h))
    : fullHeightPx;
  const offsetX = rotatedTrimBox ? -Math.round(rotatedTrimBox.x * fullWidthPx) : 0;
  const offsetY = rotatedTrimBox ? -Math.round(rotatedTrimBox.y * fullHeightPx) : 0;

  const paperVisual = useMemo(
    () => resolvePdfPaperVisual(paperTone, theme),
    [paperTone, theme],
  );

  const dpr = getDevicePixelRatioSafe();
  const fullScale = computeFullPageRenderScale(zoom, dpr);
  const needsCrop = shouldUseCropRendering(metric, zoom, rotation, dpr);
  const cropScale = needsCrop ? computeCropRenderScale(zoom, dpr) : 0;

  // Deterministic low-res placeholder (req=0 -> browser HTTP cache hit across scroll/zoom).
  const lowSrc = useMemo(
    () => buildPdfPageAssetUrl(docId, metric.page_index, 0.5, 0, { rotation }),
    [docId, metric.page_index, rotation],
  );

  // Double-buffered full-page crisp image: keeps previous loaded frame visible during zoom/resize (zero flicker).
  const [committedHiSrc, setCommittedHiSrc] = useState<string | null>(null);
  const [pendingHiSrc, setPendingHiSrc] = useState<string | null>(null);

  // Double-buffered Scheme A high-zoom cropped viewport overlay.
  const [committedCrop, setCommittedCrop] = useState<CropLayerFrame | null>(null);
  const [pendingCrop, setPendingCrop] = useState<CropLayerFrame | null>(null);

  const [spans, setSpans] = useState<PdfTextSpan[]>([]);
  const [links, setLinks] = useState<PdfPageLink[]>([]);
  const [annotations, setAnnotations] = useState<PdfPageAnnotation[]>([]);
  const [activeAnnotIdx, setActiveAnnotIdx] = useState<number | null>(null);
  const [hoveredTextLink, setHoveredTextLink] = useState<{
    idx: number;
    title: string;
    link: PdfPageLink;
  } | null>(null);
  const hoveredTextLinkIdxRef = useRef<number | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  // Reset committed frames only when document, page index, or rotation changes (NOT on zoom!).
  useEffect(() => {
    setCommittedHiSrc(null);
    setPendingHiSrc(null);
    setCommittedCrop(null);
    setPendingCrop(null);
  }, [docId, metric.page_index, rotation]);

  // Fetch normalized page text spans, links & read-only comment annotations ONLY when (docId, pageIndex) changes.
  useEffect(() => {
    let cancelled = false;
    setActiveAnnotIdx(null);
    void engineClient
      .pdfGetPageText(docId, metric.page_index)
      .then((res) => {
        if (!cancelled) setSpans(res);
      })
      .catch(() => {});
    void engineClient
      .pdfGetPageLinks(docId, metric.page_index)
      .then((res) => {
        if (!cancelled) setLinks(res);
      })
      .catch(() => {});
    void engineClient
      .pdfGetPageAnnotations(docId, metric.page_index)
      .then((res) => {
        if (!cancelled) setAnnotations(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [docId, metric.page_index]);

  useEffect(() => {
    if (activeAnnotIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setActiveAnnotIdx(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [activeAnnotIdx]);

  // Full-page HiDPI layer update: debounced 50ms and uses deterministic URL (req=0)
  // so WebView2's HTTP cache hits instantaneously when scrolling or zooming back.
  useEffect(() => {
    let cancelled = false;
    const nextUrl = buildPdfPageAssetUrl(docId, metric.page_index, fullScale, 0, {
      rotation,
      priority: 'high',
    });
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        setPendingHiSrc((prev) => (prev === nextUrl ? prev : nextUrl));
      }
    }, 50);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [docId, metric.page_index, fullScale, rotation]);

  const cropKey =
    needsCrop && viewportCrop
      ? `${viewportCrop.x.toFixed(4)},${viewportCrop.y.toFixed(4)},${viewportCrop.w.toFixed(4)},${viewportCrop.h.toFixed(4)}`
      : '';

  // Scheme A: High-zoom cropped viewport rendering (>250% or >3072px physical) with cacheable URL.
  useEffect(() => {
    if (!needsCrop || !viewportCrop) {
      setCommittedCrop(null);
      setPendingCrop(null);
      return;
    }
    let cancelled = false;
    const cropSnapshot: PdfRenderCrop = { ...viewportCrop };
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        const src = buildPdfPageAssetUrl(docId, metric.page_index, cropScale, 0, {
          rotation,
          crop: cropSnapshot,
          priority: 'high',
        });
        setPendingCrop({ src, crop: cropSnapshot });
      }
    }, 65);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // `cropKey` captures exact value changes of `viewportCrop`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, metric.page_index, needsCrop, cropScale, rotation, cropKey]);

  const activeCropDisplay = committedCrop;
  const sideways = rotation === 90 || rotation === 270;
  const textSelectionDisabled = handMode || disableTextSelection;

  const rotatedLinks = useMemo(
    () =>
      links.map((lk) => {
        const tr = transformRectForRotation(lk, rotation);
        const title =
          lk.target.target_kind === 'internal_page'
            ? t('pdf_viewer.link_internal_tooltip', {
                page: lk.target.page_index + 1,
              })
            : lk.target.uri;
        return { link: lk, rect: tr, title };
      }),
    [links, rotation, t],
  );

  const rotatedAnnotations = useMemo(
    () =>
      annotations.map((annot) => ({
        annot,
        rect: transformRectForRotation(annot, rotation),
      })),
    [annotations, rotation],
  );

  const activeAnnot =
    activeAnnotIdx !== null ? (rotatedAnnotations[activeAnnotIdx] ?? null) : null;

  function activateLink(lk: PdfPageLink) {
    if (lk.target.target_kind === 'internal_page') {
      onInternalLinkClick?.(lk.target.page_index, lk.target.target_y);
    } else {
      onExternalLinkClick?.(lk.target.uri);
    }
  }

  function handleFramePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button === 0) {
      pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
    }
  }

  function handleFrameClick(e: ReactMouseEvent<HTMLDivElement>) {
    if (handMode || rotatedLinks.length === 0) return;
    const down = pointerDownPosRef.current;
    pointerDownPosRef.current = null;
    if (down && (Math.abs(e.clientX - down.x) > 4 || Math.abs(e.clientY - down.y) > 4)) {
      return;
    }
    const sel = window.getSelection()?.toString();
    if (sel && sel.trim().length > 0) return;
    const el = frameRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    const relX = (e.clientX - box.left) / box.width;
    const relY = (e.clientY - box.top) / box.height;
    const hit = rotatedLinks.find(
      ({ rect }) =>
        relX >= rect.x &&
        relX <= rect.x + Math.max(0.01, rect.w) &&
        relY >= rect.y &&
        relY <= rect.y + Math.max(0.01, rect.h),
    );
    if (hit) {
      e.stopPropagation();
      activateLink(hit.link);
    }
  }

  return (
    <div
      data-testid={`pdf-page-${metric.page_index}`}
      data-rotation={rotation}
      data-paper-tone={paperTone}
      data-trimmed={rotatedTrimBox ? 'true' : 'false'}
      onContextMenu={(e) => onSelectionContextMenu?.(e, metric.page_index)}
      style={{
        width: `${outerWidthPx}px`,
        height: `${outerHeightPx}px`,
        backgroundColor: paperVisual.backgroundColor,
      }}
      className="relative shrink-0 overflow-hidden rounded-sm border border-[var(--ov-border-subtle)] shadow-md"
    >
      {/* Full-page inner coordinate frame shifted by trimmed margin offset so all layers stay 100% aligned */}
      <div
        ref={frameRef}
        onPointerDown={handleFramePointerDown}
        onClick={handleFrameClick}
        style={{
          position: 'absolute',
          left: `${offsetX}px`,
          top: `${offsetY}px`,
          width: `${fullWidthPx}px`,
          height: `${fullHeightPx}px`,
        }}
      >
        {/* Rasterized page stack: paper tint / smart dark invert applies ONLY here */}
        <div
          data-testid={`pdf-page-visual-${metric.page_index}`}
          style={{
            filter: paperVisual.imageFilter,
            mixBlendMode: paperVisual.mixBlendMode,
          }}
          className="absolute inset-0"
        >
          <img
            src={lowSrc}
            alt={pageLabel}
            draggable={false}
            className="block h-full w-full select-none object-fill"
          />

          {committedHiSrc && (
            <img
              data-testid={pendingHiSrc ? undefined : `pdf-page-hi-${metric.page_index}`}
              src={committedHiSrc}
              alt=""
              draggable={false}
              className="pointer-events-none absolute inset-0 block h-full w-full select-none object-fill"
            />
          )}

          {pendingHiSrc && (
            <img
              key={pendingHiSrc}
              data-testid={`pdf-page-hi-${metric.page_index}`}
              src={pendingHiSrc}
              alt=""
              draggable={false}
              onLoad={() => {
                setCommittedHiSrc(pendingHiSrc);
                setPendingHiSrc(null);
              }}
              onError={() => {
                setPendingHiSrc(null);
              }}
              className="pointer-events-none absolute inset-0 block h-full w-full select-none object-fill opacity-0 transition-opacity duration-100"
            />
          )}

          {activeCropDisplay && (
            <img
              data-testid={pendingCrop ? undefined : `pdf-page-crop-${metric.page_index}`}
              src={activeCropDisplay.src}
              alt=""
              draggable={false}
              style={{
                left: `${activeCropDisplay.crop.x * 100}%`,
                top: `${activeCropDisplay.crop.y * 100}%`,
                width: `${activeCropDisplay.crop.w * 100}%`,
                height: `${activeCropDisplay.crop.h * 100}%`,
              }}
              className="pointer-events-none absolute block select-none object-fill"
            />
          )}

          {pendingCrop && (
            <img
              key={pendingCrop.src}
              data-testid={`pdf-page-crop-${metric.page_index}`}
              src={pendingCrop.src}
              alt=""
              draggable={false}
              onLoad={() => {
                setCommittedCrop(pendingCrop);
                setPendingCrop(null);
              }}
              onError={() => {
                setPendingCrop(null);
              }}
              style={{
                left: `${pendingCrop.crop.x * 100}%`,
                top: `${pendingCrop.crop.y * 100}%`,
                width: `${pendingCrop.crop.w * 100}%`,
                height: `${pendingCrop.crop.h * 100}%`,
              }}
              className="pointer-events-none absolute block select-none object-fill opacity-0"
            />
          )}
        </div>

        {/* Search highlight rectangles (active match vivid orange vs passive amber, multi-line safe) */}
        {highlights.map((item, i) => {
          const tr = transformRectForRotation(item.rect, rotation);
          return (
            <div
              key={i}
              data-testid={item.active ? `pdf-active-hit-${metric.page_index}` : undefined}
              className={`pointer-events-none absolute rounded-[1px] ${
                item.active
                  ? 'bg-orange-500/45 ring-2 ring-orange-500'
                  : paperVisual.isDarkSurface
                    ? 'bg-amber-400/35 ring-1 ring-amber-300'
                    : 'bg-amber-300/45 ring-1 ring-amber-500'
              }`}
              style={{
                left: `${tr.x * 100}%`,
                top: `${tr.y * 100}%`,
                width: `${Math.max(1, tr.w * 100)}%`,
                height: `${Math.max(1, tr.h * 100)}%`,
              }}
            />
          );
        })}

        {/* Transient anchor landing band after jumping via outline or internal link with Y coordinate */}
        {landingFlashY !== null &&
          (sideways ? (
            <div
              data-testid={`pdf-landing-flash-${metric.page_index}`}
              style={{
                left: `${
                  Math.max(
                    0,
                    Math.min(0.96, rotation === 90 ? 1 - landingFlashY : landingFlashY),
                  ) * 100
                }%`,
              }}
              className="pointer-events-none absolute inset-y-0 w-6 -translate-x-1/4 bg-sky-500/20 ring-1 ring-sky-400/55 transition-opacity duration-500"
            />
          ) : (
            <div
              data-testid={`pdf-landing-flash-${metric.page_index}`}
              style={{
                top: `${
                  Math.max(
                    0,
                    Math.min(0.96, rotation === 180 ? 1 - landingFlashY : landingFlashY),
                  ) * 100
                }%`,
              }}
              className="pointer-events-none absolute inset-x-0 h-6 -translate-y-1/4 bg-sky-500/20 ring-1 ring-sky-400/55 transition-opacity duration-500"
            />
          ))}

        {/* Interactive internal & external PDF link annotations (below text spans so drag-selection starting on links works smoothly) */}
        {!handMode && rotatedLinks.length > 0 && (
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            {rotatedLinks.map(({ link: lk, rect: tr, title }, idx) => (
              <button
                key={idx}
                type="button"
                data-testid={`pdf-link-${metric.page_index}-${idx}`}
                title={title}
                aria-label={title}
                onMouseEnter={(e) => {
                  if (lk.target.target_kind === 'internal_page') {
                    onInternalLinkHover?.(
                      lk.target.page_index,
                      lk.target.target_y ?? null,
                      e.clientX,
                      e.clientY,
                      lk.label ?? null,
                    );
                  }
                }}
                onMouseLeave={() => {
                  if (lk.target.target_kind === 'internal_page') {
                    onInternalLinkLeave?.();
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onInternalLinkLeave?.();
                  const sel = window.getSelection()?.toString();
                  if (sel && sel.trim().length > 0) return;
                  activateLink(lk);
                }}
                style={{
                  left: `${tr.x * 100}%`,
                  top: `${tr.y * 100}%`,
                  width: `${Math.max(1, tr.w * 100)}%`,
                  height: `${Math.max(1, tr.h * 100)}%`,
                }}
                className="pointer-events-auto absolute cursor-pointer rounded-[2px] border border-transparent transition-colors hover:border-sky-500/60 hover:bg-sky-400/15"
              />
            ))}
          </div>
        )}

        {/* Transparent selectable text overlay with rotation-aware CSS geometry & Canvas-measured scaleX alignment */}
        <div
          ref={textLayerRef}
          data-testid={`pdf-text-layer-${metric.page_index}`}
          onMouseDown={(e) => {
            if (e.button !== 0 || textSelectionDisabled) return;
            const target = e.target as HTMLElement | null;
            const layer = textLayerRef.current;
            if (!layer || !target?.closest('[data-pdf-span="1"]')) return;
            layer.dataset.selecting = 'true';
            const endSelecting = () => {
              delete layer.dataset.selecting;
            };
            window.addEventListener('mouseup', endSelecting, { once: true });
            window.addEventListener('blur', endSelecting, { once: true });
          }}
          onMouseMove={(e) => {
            if (handMode || rotatedLinks.length === 0 || e.buttons !== 0) return;
            const frame = frameRef.current;
            if (!frame) return;
            const fr = frame.getBoundingClientRect();
            if (fr.width <= 0 || fr.height <= 0) return;
            const nx = (e.clientX - fr.left) / fr.width;
            const ny = (e.clientY - fr.top) / fr.height;
            const foundIdx = rotatedLinks.findIndex(
              ({ rect }) =>
                nx >= rect.x &&
                nx <= rect.x + Math.max(0.01, rect.w) &&
                ny >= rect.y &&
                ny <= rect.y + Math.max(0.01, rect.h),
            );
            if (foundIdx >= 0) {
              const matched = rotatedLinks[foundIdx];
              if (hoveredTextLinkIdxRef.current !== foundIdx) {
                hoveredTextLinkIdxRef.current = foundIdx;
                setHoveredTextLink({ idx: foundIdx, title: matched.title, link: matched.link });
                if (matched.link.target.target_kind === 'internal_page') {
                  onInternalLinkHover?.(
                    matched.link.target.page_index,
                    matched.link.target.target_y ?? null,
                    e.clientX,
                    e.clientY,
                    matched.link.label ?? null,
                  );
                } else {
                  onInternalLinkLeave?.();
                }
              }
            } else if (hoveredTextLinkIdxRef.current !== null) {
              hoveredTextLinkIdxRef.current = null;
              setHoveredTextLink(null);
              onInternalLinkLeave?.();
            }
          }}
          onMouseLeave={() => {
            if (hoveredTextLinkIdxRef.current !== null) {
              hoveredTextLinkIdxRef.current = null;
              setHoveredTextLink(null);
              onInternalLinkLeave?.();
            }
          }}
          className={`ov-pdf-text-layer select-none absolute inset-0 overflow-hidden ${
            paperVisual.isDarkSurface ? 'ov-pdf-text-layer-dark' : ''
          } ${
            textSelectionDisabled
              ? 'pointer-events-none'
              : `pointer-events-auto ${hoveredTextLink ? 'cursor-pointer' : 'cursor-text'}`
          }`}
        >
          <div
            data-testid={`pdf-text-end-${metric.page_index}`}
            aria-hidden="true"
            className="ov-pdf-text-end pointer-events-none absolute inset-0 z-[1] select-none"
          />
          {spans.map((sp, idx) => {
            const tr = transformRectForRotation(sp, rotation);
            const intrinsicAngle = normalizeRotation(sp.angle_deg);
            const effectiveAngle = normalizeRotation(intrinsicAngle + rotation);
            const effectiveSideways = effectiveAngle === 90 || effectiveAngle === 270;
            const targetW = tr.w * fullWidthPx;
            const targetH = tr.h * fullHeightPx;
            const lenPx = effectiveSideways ? targetH : targetW;
            const linePx = effectiveSideways ? targetW : targetH;
            const fontPx = Math.max(4, linePx * 0.88);
            const scaleX = measureSpanScaleX(sp.text, fontPx, lenPx);

            // Origin corner of unrotated top-left (0, 0) under combined intrinsic + user CW rotation
            const leftPct =
              effectiveAngle === 90 || effectiveAngle === 180 ? (tr.x + tr.w) * 100 : tr.x * 100;
            const topPct =
              effectiveAngle === 180 || effectiveAngle === 270 ? (tr.y + tr.h) * 100 : tr.y * 100;
            const transforms: string[] = [];
            if (effectiveAngle !== 0) transforms.push(`rotate(${effectiveAngle}deg)`);
            if (scaleX !== 1) transforms.push(`scaleX(${scaleX})`);

            const cx = tr.x + tr.w * 0.5;
            const cy = tr.y + tr.h * 0.5;
            const overlappingLink =
              !handMode && rotatedLinks.length > 0
                ? rotatedLinks.find(
                    ({ rect }) =>
                      cx >= rect.x &&
                      cx <= rect.x + Math.max(0.01, rect.w) &&
                      cy >= rect.y &&
                      cy <= rect.y + Math.max(0.01, rect.h),
                  )
                : undefined;
            const hitPadY =
              effectiveAngle === 0 ? Math.max(1, Math.min(4, Math.round(linePx * 0.16))) : 0;
            const spanHasPointerLink = Boolean(overlappingLink);

            return (
              <span
                key={idx}
                data-pdf-span="1"
                data-pdf-page={metric.page_index}
                data-pdf-angle={effectiveAngle}
                data-pdf-x={tr.x.toFixed(5)}
                data-pdf-y={tr.y.toFixed(5)}
                data-pdf-h={tr.h.toFixed(5)}
                title={hoveredTextLink?.title ?? overlappingLink?.title}
                onMouseEnter={(e) => {
                  if (e.buttons !== 0) return;
                  if (overlappingLink?.link.target.target_kind === 'internal_page') {
                    onInternalLinkHover?.(
                      overlappingLink.link.target.page_index,
                      overlappingLink.link.target.target_y ?? null,
                      e.clientX,
                      e.clientY,
                      overlappingLink.link.label ?? sp.text,
                    );
                  }
                }}
                onMouseLeave={() => {
                  if (overlappingLink?.link.target.target_kind === 'internal_page') {
                    onInternalLinkLeave?.();
                  }
                }}
                className={`${
                  textSelectionDisabled
                    ? 'pointer-events-none select-none'
                    : `pointer-events-auto select-text ${spanHasPointerLink ? 'cursor-pointer' : 'cursor-text'}`
                }`}
                style={{
                  position: 'absolute',
                  zIndex: 2,
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  height: `${Math.max(1, linePx)}px`,
                  paddingBlock: hitPadY > 0 ? `${hitPadY}px` : undefined,
                  marginTop: hitPadY > 0 ? `-${hitPadY}px` : undefined,
                  boxSizing: hitPadY > 0 ? 'content-box' : undefined,
                  color: 'transparent',
                  fontSize: `${fontPx}px`,
                  fontFamily: 'sans-serif',
                  lineHeight: `${Math.max(1, linePx)}px`,
                  whiteSpace: 'pre',
                  transform: transforms.length > 0 ? transforms.join(' ') : undefined,
                  transformOrigin: '0% 0%',
                }}
              >
                {sp.text}
              </span>
            );
          })}
        </div>

        {/* Read-only PDF comment/note annotation badges & popover */}
        {!textSelectionDisabled && rotatedAnnotations.length > 0 && (
          <div className="pointer-events-none absolute inset-0">
            {rotatedAnnotations.map(({ annot, rect }, idx) => {
              const isOpen = activeAnnotIdx === idx;
              const anchorX = Math.min(0.96, Math.max(0.01, rect.x + rect.w));
              const anchorY = Math.min(0.96, Math.max(0.01, rect.y));
              return (
                <button
                  key={idx}
                  type="button"
                  data-testid={`pdf-annot-${metric.page_index}-${idx}`}
                  title={annot.author ? `${annot.author}: ${annot.contents}` : annot.contents}
                  aria-label={t('pdf_viewer.annot_title')}
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveAnnotIdx((prev) => (prev === idx ? null : idx));
                  }}
                  style={{
                    left: `${anchorX * 100}%`,
                    top: `${anchorY * 100}%`,
                  }}
                  className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex h-4 w-4 items-center justify-center rounded-full border text-[10px] shadow-xs transition-transform hover:scale-110 ${
                    isOpen
                      ? 'border-amber-600 bg-amber-400 text-amber-950'
                      : 'border-amber-500/80 bg-amber-300/90 text-amber-950'
                  }`}
                >
                  <span aria-hidden="true">i</span>
                </button>
              );
            })}

            {activeAnnot && (
              <div
                data-testid="pdf-annot-popover"
                role="dialog"
                aria-label={t('pdf_viewer.annot_title')}
                onClick={(e) => e.stopPropagation()}
                style={{
                  left: `${Math.min(0.62, Math.max(0.03, activeAnnot.rect.x)) * 100}%`,
                  top: `${Math.min(0.72, Math.max(0.04, activeAnnot.rect.y + activeAnnot.rect.h + 0.015)) * 100}%`,
                }}
                className="pointer-events-auto absolute z-30 w-64 max-w-[90%] rounded-lg border border-[var(--ov-border)] bg-[var(--ov-bg)] p-2.5 text-xs text-[var(--ov-fg)] shadow-xl"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-[var(--ov-border-subtle)] pb-1">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-[var(--ov-fg)]">
                      {activeAnnot.annot.author ||
                        (activeAnnot.annot.kind === 'note'
                          ? t('pdf_viewer.annot_kind_note')
                          : activeAnnot.annot.kind === 'highlight'
                            ? t('pdf_viewer.annot_kind_highlight')
                            : t('pdf_viewer.annot_kind_comment'))}
                    </div>
                    {activeAnnot.annot.modified_date && (
                      <div className="truncate text-[10px] text-[var(--ov-muted)]">
                        {formatAnnotDate(activeAnnot.annot.modified_date, i18n.language)}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid="pdf-annot-copy"
                      onClick={() => {
                        if (navigator.clipboard?.writeText) {
                          void navigator.clipboard.writeText(activeAnnot.annot.contents);
                        }
                      }}
                      className="ov-btn-ghost px-1.5 py-0.5 text-[10px]"
                    >
                      {t('pdf_viewer.annot_copy')}
                    </button>
                    <button
                      type="button"
                      data-testid="pdf-annot-close"
                      aria-label={t('pdf_viewer.annot_close')}
                      onClick={() => setActiveAnnotIdx(null)}
                      className="ov-btn-ghost px-1.5 py-0.5 text-[10px]"
                    >
                      ×
                    </button>
                  </div>
                </div>
                <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words select-text text-[12px] leading-relaxed text-[var(--ov-fg)]">
                  {activeAnnot.annot.contents}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
