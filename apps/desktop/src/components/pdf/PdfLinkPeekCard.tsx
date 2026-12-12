import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildPdfPageAssetUrl } from '../../services/engineClient';
import type { ThemeId } from '../../store/appStore';
import type { PdfPaperToneMode } from '../../types/pdf';
import type { PdfRenderCrop } from '../../types/engine';
import { transformRectForRotation, type PdfRotation } from './pdfGeometry';
import { resolvePdfPaperVisual } from './pdfReadingHelpers';

export interface PdfLinkPeekState {
  targetPage: number;
  targetY: number | null;
  clientX: number;
  clientY: number;
  linkLabel?: string | null;
}

const FIGURE_LINK_RE =
  /\b(?:fig(?:ure)?s?\.?|diagram|chart|graph|illustration|image|photo|plate)\b|图\s*\d|插图|示意图|图表/i;

export function isFigureLinkLabel(label?: string | null): boolean {
  if (!label) return false;
  return FIGURE_LINK_RE.test(label);
}

/**
 * Computes a normalized vertical crop window for the cross-reference peek card.
 * Figure/diagram references typically anchor near a bottom caption, so we bias the window
 * upward and expand vertical span to frame the full figure + caption instead of slicing it off.
 */
export function computePdfPeekCrop(
  targetY: number | null,
  linkLabel?: string | null,
  panDelta = 0,
): PdfRenderCrop {
  const isFigure = isFigureLinkLabel(linkLabel);
  const cropHeight = isFigure ? 0.72 : 0.52;
  const clampedTargetY =
    typeof targetY === 'number' && Number.isFinite(targetY)
      ? Math.max(0, Math.min(1, targetY))
      : null;
  const baseY =
    clampedTargetY === null
      ? 0
      : isFigure
        ? clampedTargetY - cropHeight * 0.78
        : clampedTargetY - 0.14;
  const cropY = Math.max(0, Math.min(1 - cropHeight, baseY + panDelta));
  return { x: 0, y: cropY, w: 1, h: cropHeight };
}

interface PdfLinkPeekCardProps {
  docId: number;
  peek: PdfLinkPeekState | null;
  rotation: PdfRotation;
  paperTone: PdfPaperToneMode;
  theme: ThemeId;
  pageLabel?: string | null;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onJump: (pageIndex: number, targetY: number | null) => void;
  onOpenSplit: (pageIndex: number) => void;
}

/**
 * Sioyek-style cross-reference hover preview card (Peek / Portal).
 * Renders a crisp cropped viewport slice framed around the internal link destination
 * (with upward figure-aware framing, wheel panning, and one-click full-page toggle)
 * so readers can inspect figures, tables, equations, or citations without losing place.
 */
export function PdfLinkPeekCard({
  docId,
  peek,
  rotation,
  paperTone,
  theme,
  pageLabel,
  onMouseEnter,
  onMouseLeave,
  onJump,
  onOpenSplit,
}: PdfLinkPeekCardProps) {
  const { t, i18n } = useTranslation('common');
  const [fullPage, setFullPage] = useState(false);
  const [panDelta, setPanDelta] = useState(0);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const peekTargetPage = peek?.targetPage ?? null;
  const peekTargetY = peek?.targetY ?? null;
  const peekLabel = peek?.linkLabel ?? null;

  useEffect(() => {
    setFullPage(false);
    setPanDelta(0);
  }, [peekTargetPage, peekTargetY, peekLabel]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !peek) return;
    const onWheel = (e: WheelEvent) => {
      if (fullPage || e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.deltaY > 0 ? 0.08 : -0.08;
      const baseCrop = computePdfPeekCrop(peek.targetY, peek.linkLabel, 0);
      const maxCropY = 1 - baseCrop.h;
      setPanDelta((prev) => {
        const nextY = Math.max(0, Math.min(maxCropY, baseCrop.y + prev + step));
        return nextY - baseCrop.y;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [peek, fullPage]);

  if (!peek) return null;

  const rawCrop = fullPage
    ? undefined
    : computePdfPeekCrop(peek.targetY, peek.linkLabel, panDelta);
  const crop: PdfRenderCrop | undefined =
    rawCrop && rotation !== 0 ? transformRectForRotation(rawCrop, rotation) : rawCrop;
  const imgSrc = buildPdfPageAssetUrl(docId, peek.targetPage, 1.5, 0, {
    rotation,
    crop,
    priority: 'high',
  });

  const paperVisual = resolvePdfPaperVisual(paperTone, theme);
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const cardW = Math.min(420, Math.max(280, vw - 24));
  const cardH = Math.min(316, Math.max(220, vh - 24));
  const leftPx = Math.max(12, Math.min(vw - cardW - 12, peek.clientX + 14));
  const topPx =
    peek.clientY + cardH + 20 > vh
      ? Math.max(12, peek.clientY - cardH - 14)
      : Math.max(12, peek.clientY + 14);

  const formattedPage =
    pageLabel?.trim() || new Intl.NumberFormat(i18n.language).format(peek.targetPage + 1);

  return (
    <div
      data-testid="pdf-link-peek"
      role="tooltip"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{
        left: `${leftPx}px`,
        top: `${topPx}px`,
        width: `${cardW}px`,
      }}
      className="fixed z-50 overflow-hidden rounded-lg border border-[var(--ov-border)] bg-[var(--ov-bg)] shadow-2xl"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--ov-border-subtle)] bg-[var(--ov-chrome)] px-2.5 py-1.5 text-[11px]">
        <span className="ov-num truncate font-medium text-[var(--ov-fg)]">
          {t('pdf_viewer.peek_page_label', { page: formattedPage })}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="pdf-peek-mode-toggle"
            onClick={() => setFullPage((v) => !v)}
            className="ov-btn-ghost px-1.5 py-0.5 text-[10px]"
          >
            {fullPage ? t('pdf_viewer.peek_focus') : t('pdf_viewer.peek_full_page')}
          </button>
          <button
            type="button"
            data-testid="pdf-peek-jump"
            onClick={() => onJump(peek.targetPage, peek.targetY)}
            className="ov-btn-ghost px-1.5 py-0.5 text-[10px]"
          >
            {t('pdf_viewer.peek_jump')}
          </button>
          <button
            type="button"
            data-testid="pdf-peek-split"
            onClick={() => onOpenSplit(peek.targetPage)}
            className="ov-btn-ghost px-1.5 py-0.5 text-[10px]"
          >
            {t('pdf_viewer.peek_split')}
          </button>
        </div>
      </div>
      <div
        ref={viewportRef}
        style={{
          height: `${cardH - 36}px`,
          backgroundColor: paperVisual.backgroundColor,
        }}
        className="relative overflow-hidden"
      >
        <img
          data-testid="pdf-peek-img"
          src={imgSrc}
          alt=""
          draggable={false}
          decoding="async"
          style={{
            filter: paperVisual.imageFilter,
            mixBlendMode: paperVisual.mixBlendMode,
          }}
          className="block h-full w-full select-none object-contain object-center"
        />
      </div>
    </div>
  );
}
