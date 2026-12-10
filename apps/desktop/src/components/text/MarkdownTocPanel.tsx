import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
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

/** Selector of the entry for heading `id` (attribute value quoted). */
function entrySelector(id: string): string {
  return `[data-toc-id="${id.replace(/["\\]/g, '\\$&')}"]`;
}

/**
 * Outline of the rendered Markdown. The list is rendered once per set of entries; scrolling
 * only moves the current entry (`aria-current`), which is set on the two entries concerned
 * without re-rendering the list, however long the document.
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
  const navRef = useRef<HTMLElement | null>(null);
  const currentRef = useRef<HTMLElement | null>(null);

  // The same element while the entries are unchanged, so React skips the whole list.
  const list = useMemo(
    () => (
      <ul className="flex flex-col gap-0.5">
        {items.map((item) => (
          <MarkdownTocEntry
            key={item.id}
            item={item}
            indentPx={Math.min(4, Math.max(0, item.level - minLevel)) * 12 + 8}
            onJump={onJump}
          />
        ))}
      </ul>
    ),
    [items, minLevel, onJump],
  );

  useLayoutEffect(() => {
    const next = activeId
      ? navRef.current?.querySelector<HTMLElement>(entrySelector(activeId)) ?? null
      : null;
    if (currentRef.current && currentRef.current !== next) {
      currentRef.current.removeAttribute('aria-current');
    }
    next?.setAttribute('aria-current', 'location');
    currentRef.current = next;
  }, [activeId, list]);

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
      <nav ref={navRef} className="min-h-0 flex-1 overflow-y-auto p-2">
        {list}
      </nav>
    </aside>
  );
});

interface MarkdownTocEntryProps {
  item: MarkdownTocItem;
  indentPx: number;
  onJump: (id: string) => void;
}

/** One outline entry; the current one is styled through `aria-current` (see index.css). */
const MarkdownTocEntry = memo(function MarkdownTocEntry({
  item,
  indentPx,
  onJump,
}: MarkdownTocEntryProps) {
  return (
    <li className="ov-md-toc-item">
      <button
        type="button"
        data-testid={`md-toc-item-${item.id}`}
        data-toc-id={item.id}
        onClick={() => onJump(item.id)}
        style={{ paddingInlineStart: `${indentPx}px` }}
        className="ov-md-toc-entry w-full truncate rounded py-1 pe-2 text-start text-[11px] transition-colors"
        title={item.text}
      >
        {item.text}
      </button>
    </li>
  );
});
