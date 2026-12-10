import { useEffect, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

export interface EpubFootnoteData {
  label: string;
  html: string;
  targetSpine: number;
  targetFragment: string | null;
  mode?: 'footnote' | 'xref';
}

interface EpubFootnotePopoverProps {
  footnote: EpubFootnoteData;
  onJumpToSource: () => void;
  onOpenInSplit?: () => void;
  onNavigateLink?: (href: string, anchorEl: HTMLAnchorElement) => void;
  onClose: () => void;
}

export function EpubFootnotePopover({
  footnote,
  onJumpToSource,
  onOpenInSplit,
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

  const isXref = footnote.mode === 'xref';
  const titleText = t(isXref ? 'epub_viewer.xref_title' : 'epub_viewer.footnote_title');
  const jumpText = t(isXref ? 'epub_viewer.xref_jump' : 'epub_viewer.footnote_jump');

  return (
    <div
      data-testid={isXref ? 'epub-xref-popover' : 'epub-footnote-popover'}
      role="dialog"
      aria-label={titleText}
      className="ov-popover absolute inset-x-4 bottom-4 z-40 mx-auto max-w-xl rounded-xl p-3.5 text-xs text-[var(--ov-popover-fg)]"
    >
      <div className="mb-2 flex items-center justify-between gap-2 border-b border-[var(--ov-border-subtle)] pb-1.5">
        <span className="min-w-0 truncate font-semibold text-[var(--ov-fg)]">
          {titleText} {footnote.label ? `· ${footnote.label}` : ''}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {onOpenInSplit && (
            <button
              type="button"
              data-testid="epub-peek-open-split-btn"
              onClick={onOpenInSplit}
              className="ov-btn-ghost h-6 border border-[var(--ov-border)] px-2 text-[11px]"
            >
              {t('epub_viewer.split_open_here')}
            </button>
          )}
          <button
            type="button"
            data-testid={isXref ? 'epub-xref-jump-btn' : 'epub-footnote-jump-btn'}
            onClick={onJumpToSource}
            className="ov-btn-ghost h-6 border border-[var(--ov-border)] px-2 text-[11px]"
          >
            {jumpText}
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
