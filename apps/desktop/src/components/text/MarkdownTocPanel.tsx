import { memo, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

export interface MarkdownTocItem {
  id: string;
  level: number;
  text: string;
}

interface MarkdownTocPanelProps {
  panelRef: RefObject<HTMLElement | null>;
  docId: number;
  /** Headings in the document (before filtering). */
  totalCount: number;
  /** Headings shown, after filtering. */
  items: readonly MarkdownTocItem[];
  minLevel: number;
  activeId: string | null;
  filter: string;
  onFilterChange: (value: string) => void;
  onJump: (id: string) => void;
}

/**
 * Outline of the rendered Markdown. Memoized, like its entries: scrolling changes only the
 * current entry, so only the two entries whose highlight changes re-render.
 */
export const MarkdownTocPanel = memo(function MarkdownTocPanel({
  panelRef,
  docId,
  totalCount,
  items,
  minLevel,
  activeId,
  filter,
  onFilterChange,
  onJump,
}: MarkdownTocPanelProps) {
  const { t } = useTranslation('common');
  return (
    <aside
      ref={panelRef}
      id={`md-toc-${docId}`}
      data-testid="markdown-toc-panel"
      aria-label={t('text_viewer.md_toc_title')}
      className="ov-md-toc-panel flex min-h-0 min-w-0 shrink-0 flex-col bg-[var(--ov-chrome)] text-xs"
    >
      <div className="flex items-center border-b border-[var(--ov-border-subtle)] px-8 py-2">
        <div className="flex items-center gap-1.5">
          <span className="font-semibold text-[var(--ov-fg)]">{t('text_viewer.md_toc_title')}</span>
          <span className="ov-num rounded bg-[var(--ov-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ov-muted)]">
            {totalCount}
          </span>
        </div>
      </div>
      {totalCount >= 4 && (
        <div className="border-b border-[var(--ov-border-subtle)] px-2 py-1.5">
          <input
            type="text"
            data-testid="md-toc-filter-input"
            value={filter}
            onChange={(e) => onFilterChange(e.target.value)}
            placeholder={t('text_viewer.md_toc_filter_placeholder')}
            className="ov-input h-6 w-full text-[11px]"
          />
        </div>
      )}
      <nav className="min-h-0 flex-1 overflow-y-auto p-2">
        <ul className="flex flex-col gap-0.5">
          {items.map((item) => (
            <MarkdownTocEntry
              key={item.id}
              item={item}
              indentPx={Math.min(4, Math.max(0, item.level - minLevel)) * 12 + 8}
              active={activeId === item.id}
              onJump={onJump}
            />
          ))}
        </ul>
      </nav>
    </aside>
  );
});

interface MarkdownTocEntryProps {
  item: MarkdownTocItem;
  indentPx: number;
  active: boolean;
  onJump: (id: string) => void;
}

const MarkdownTocEntry = memo(function MarkdownTocEntry({
  item,
  indentPx,
  active,
  onJump,
}: MarkdownTocEntryProps) {
  return (
    <li>
      <button
        type="button"
        data-testid={`md-toc-item-${item.id}`}
        aria-current={active ? 'location' : undefined}
        onClick={() => onJump(item.id)}
        style={{ paddingInlineStart: `${indentPx}px` }}
        className={`w-full truncate rounded py-1 pe-2 text-start text-[11px] transition-colors ${
          active
            ? 'bg-[var(--ov-accent-soft)] font-semibold text-[var(--ov-fg)]'
            : 'text-[var(--ov-muted)] hover:bg-[var(--ov-surface)] hover:text-[var(--ov-fg)]'
        }`}
        title={item.text}
      >
        {item.text}
      </button>
    </li>
  );
});
