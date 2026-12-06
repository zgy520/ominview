import { useTranslation } from 'react-i18next';
import { buildPdfPageAssetUrl } from '../../services/engineClient';
import type { PdfPaperToneMode, ThemeId } from '../../store/appStore';
import type { PdfRenderCrop } from '../../types/engine';
import { transformRectForRotation, type PdfRotation } from './pdfGeometry';
import { resolvePdfPaperVisual } from './pdfReadingHelpers';

export interface PdfLinkPeekState {
  targetPage: number;
  targetY: number | null;
  clientX: number;
  clientY: number;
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
 * Renders a crisp cropped viewport slice centered on the internal link destination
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
  if (!peek) return null;

  const cropHeight = 0.48;
  const targetY =
    typeof peek.targetY === 'number' && Number.isFinite(peek.targetY)
      ? Math.max(0, Math.min(1, peek.targetY))
      : 0;
  const cropY = Math.max(0, Math.min(1 - cropHeight, targetY - 0.14));
  const rawCrop: PdfRenderCrop = { x: 0, y: cropY, w: 1, h: cropHeight };
  const crop: PdfRenderCrop =
    rotation === 0 ? rawCrop : transformRectForRotation(rawCrop, rotation);
  const imgSrc = buildPdfPageAssetUrl(docId, peek.targetPage, 1.5, 0, {
    rotation,
    crop,
    priority: 'high',
  });

  const paperVisual = resolvePdfPaperVisual(paperTone, theme);
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const cardW = 360;
  const cardH = 260;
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
          style={{
            filter: paperVisual.imageFilter,
            mixBlendMode: paperVisual.mixBlendMode,
          }}
          className="block h-full w-full select-none object-contain object-top"
        />
      </div>
    </div>
  );
}
