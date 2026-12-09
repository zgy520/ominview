import { useEffect, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

export interface EpubFootnoteData {
  label: string;
  html: string;
  targetSpine: number;
  targetFragment: string | null;
}

interface EpubFootnotePopoverProps {
  footnote: EpubFootnoteData;
  onJumpToSource: () => void;
  onNavigateLink?: (href: string, anchorEl: HTMLAnchorElement) => void;
  onClose: () => void;
}

export function EpubFootnotePopover({
  footnote,
  onJumpToSource,
  onNavigateLink,
  onClose,
}: EpubFootnotePopoverProps) {
  const { t } = useTranslation('common');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return (
    <div
      data-testid="epub-footnote-popover"
      role="dialog"
      aria-label={t('epub_viewer.footnote_title')}
      className="ov-popover absolute inset-x-4 bottom-4 z-40 mx-auto max-w-xl rounded-xl p-3.5 text-xs text-[var(--ov-popover-fg)]"
    >
      <div className="mb-2 flex items-center justify-between gap-2 border-b border-[var(--ov-border-subtle)] pb-1.5">
        <span className="font-semibold text-[var(--ov-fg)]">
          {t('epub_viewer.footnote_title')} {footnote.label ? `· ${footnote.label}` : ''}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="epub-footnote-jump-btn"
            onClick={onJumpToSource}
            className="ov-btn-ghost h-6 border border-[var(--ov-border)] px-2 text-[11px]"
          >
            {t('epub_viewer.footnote_jump')}
          </button>
          <button
            type="button"
            aria-label={t('epub_viewer.close')}
            onClick={onClose}
            className="ov-btn-ghost h-6 px-2 text-[11px]"
          >
            ✕
          </button>
        </div>
      </div>
      <div
        className="ov-epub-content ov-epub-publisher max-h-48 overflow-auto wrap-anywhere text-[13px] leading-relaxed"
        onClick={(e: MouseEvent<HTMLDivElement>) => {
          const anchor = (e.target as HTMLElement | null)?.closest('a');
          if (!anchor) return;
          const href = anchor.getAttribute('href') ?? '';
          if (href.startsWith('#') && onNavigateLink) {
            e.preventDefault();
            onNavigateLink(href, anchor);
          }
        }}
        dangerouslySetInnerHTML={{ __html: footnote.html }}
      />
    </div>
  );
}
