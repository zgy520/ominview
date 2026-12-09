import { useTranslation } from 'react-i18next';
import type { EpubFontFamily, EpubStyleMode, EpubWritingMode } from '../../types/epub';
import { DEFAULT_EPUB_FONT_SIZE, LINE_HEIGHTS, MARGIN_VALUES } from './epubPagination';

interface EpubTypographyPopoverProps {
  fontSize: number;
  lineHeightIdx: number;
  marginLevel: number;
  fontFamily: EpubFontFamily;
  styleMode: EpubStyleMode;
  writingMode: EpubWritingMode;
  onChangeFontSize: (updater: (prev: number) => number) => void;
  onCycleLineHeight: () => void;
  onCycleMargin: () => void;
  onChangeFontFamily: (next: EpubFontFamily) => void;
  onChangeStyleMode: (next: EpubStyleMode) => void;
  onToggleWritingMode: () => void;
}

const FONT_CYCLE: EpubFontFamily[] = ['serif', 'sans', 'mono', 'publisher'];

export function EpubTypographyPopover({
  fontSize,
  lineHeightIdx,
  marginLevel,
  fontFamily,
  styleMode,
  writingMode,
  onChangeFontSize,
  onCycleLineHeight,
  onCycleMargin,
  onChangeFontFamily,
  onChangeStyleMode,
  onToggleWritingMode,
}: EpubTypographyPopoverProps) {
  const { t } = useTranslation('common');
  const lineHeight = LINE_HEIGHTS[lineHeightIdx] ?? 1.75;
  const padPx = MARGIN_VALUES[marginLevel] ?? 40;

  const fontLabelKey =
    fontFamily === 'publisher'
      ? 'epub_viewer.font_publisher'
      : fontFamily === 'mono'
        ? 'epub_viewer.font_mono'
        : fontFamily === 'sans'
          ? 'epub_viewer.font_sans'
          : 'epub_viewer.font_serif';

  const cycleFont = () => {
    const idx = FONT_CYCLE.indexOf(fontFamily);
    onChangeFontFamily(FONT_CYCLE[(idx + 1) % FONT_CYCLE.length]);
  };

  return (
    <div
      data-testid="epub-typography-popover"
      className="ov-popover absolute end-0 top-full z-40 mt-1.5 flex w-68 flex-col gap-2.5 rounded-xl p-3 text-xs text-[var(--ov-popover-fg)]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[var(--ov-muted)]">{t('epub_viewer.typography_toggle')}</span>
        <div className="flex items-center gap-1">
          <div className="ov-segmented">
            <button
              type="button"
              aria-label={t('epub_viewer.font_smaller')}
              onClick={() => onChangeFontSize((s) => Math.max(12, s - 1))}
              className="ov-seg-item text-[var(--ov-fg)]"
            >
              A-
            </button>
            <button
              type="button"
              title={t('epub_viewer.font_reset')}
              onClick={() => onChangeFontSize(() => DEFAULT_EPUB_FONT_SIZE)}
              className="ov-num px-2 font-mono text-[11px] hover:text-[var(--ov-fg)]"
            >
              {fontSize}
            </button>
            <button
              type="button"
              aria-label={t('epub_viewer.font_larger')}
              onClick={() => onChangeFontSize((s) => Math.min(30, s + 1))}
              className="ov-seg-item text-[var(--ov-fg)]"
            >
              A+
            </button>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-[var(--ov-border-subtle)] pt-2">
        <span className="text-[var(--ov-muted)]">{t('epub_viewer.style_mode')}</span>
        <div className="ov-segmented">
          <button
            type="button"
            onClick={() => onChangeStyleMode('publisher')}
            className={`ov-seg-item ${styleMode === 'publisher' ? 'ov-seg-item-active' : ''}`}
          >
            {t('epub_viewer.style_publisher')}
          </button>
          <button
            type="button"
            onClick={() => onChangeStyleMode('clean')}
            className={`ov-seg-item ${styleMode === 'clean' ? 'ov-seg-item-active' : ''}`}
          >
            {t('epub_viewer.style_clean')}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--ov-border-subtle)] pt-2">
        <button
          type="button"
          onClick={onCycleLineHeight}
          className="rounded-md border border-[var(--ov-border)] bg-[var(--ov-surface)] px-2 py-1.5 text-center transition-colors hover:bg-[var(--ov-popover-hover)]"
        >
          {t('epub_viewer.line_height')} · {lineHeight}
        </button>
        <button
          type="button"
          onClick={onCycleMargin}
          className="rounded-md border border-[var(--ov-border)] bg-[var(--ov-surface)] px-2 py-1.5 text-center transition-colors hover:bg-[var(--ov-popover-hover)]"
        >
          {t('epub_viewer.margin')} · {padPx}px
        </button>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={cycleFont}
          className="rounded-md border border-[var(--ov-border)] bg-[var(--ov-surface)] px-2 py-1.5 text-center transition-colors hover:bg-[var(--ov-popover-hover)]"
        >
          {t(fontLabelKey)}
        </button>
        <button
          type="button"
          onClick={onToggleWritingMode}
          className={`rounded-md border px-2 py-1.5 text-center transition-colors ${
            writingMode === 'vertical'
              ? 'border-[var(--ov-fg)] bg-[var(--ov-accent-soft)] text-[var(--ov-popover-fg)]'
              : 'border-[var(--ov-border)] bg-[var(--ov-surface)] hover:bg-[var(--ov-popover-hover)]'
          }`}
        >
          {writingMode === 'vertical'
            ? t('epub_viewer.writing_vertical')
            : t('epub_viewer.writing_horizontal')}
        </button>
      </div>
    </div>
  );
}
