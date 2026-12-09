import { useMemo, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { rewriteEpubResourceUrls } from '../../services/engineClient';
import type { DocBookmarkItem } from '../../types/core';
import type {
  EpubBookInfo,
  EpubSearchHit,
  EpubSidebarTab,
  EpubTocItem,
} from '../../types/epub';

interface EpubTocSidebarProps {
  docId: number;
  book: EpubBookInfo;
  fallbackTitle: string;
  activeSpineIndex: number;
  activeFragment: string | null;
  sidebarTab: EpubSidebarTab;
  onChangeSidebarTab: (tab: EpubSidebarTab) => void;
  bookmarks: DocBookmarkItem[];
  onAddCurrentBookmark: () => void;
  onSelectBookmark: (item: DocBookmarkItem) => void;
  onDeleteBookmark: (bookmarkId: string) => void;
  searchHits: EpubSearchHit[];
  activeSearchHitIndex: number;
  onSelectSearchHit: (hitIndex: number) => void;
  panelRef: RefObject<HTMLElement | null>;
  onSelectToc: (item: EpubTocItem) => void;
}

export function EpubTocSidebar({
  docId,
  book,
  fallbackTitle,
  activeSpineIndex,
  activeFragment,
  sidebarTab,
  onChangeSidebarTab,
  bookmarks,
  onAddCurrentBookmark,
  onSelectBookmark,
  onDeleteBookmark,
  searchHits,
  activeSearchHitIndex,
  onSelectSearchHit,
  panelRef,
  onSelectToc,
}: EpubTocSidebarProps) {
  const { t } = useTranslation('common');
  const [filterText, setFilterText] = useState('');
  const coverUrl = book.cover_href
    ? rewriteEpubResourceUrls(`omniview-epub://res/${book.cover_href}`, docId)
    : null;

  const filteredToc = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return book.toc;
    return book.toc.filter((item) => item.title.toLowerCase().includes(q));
  }, [book.toc, filterText]);

  const hasExactFragmentMatch = useMemo(() => {
    if (!activeFragment) return false;
    return book.toc.some(
      (item) => item.spine_index === activeSpineIndex && item.fragment === activeFragment,
    );
  }, [book.toc, activeSpineIndex, activeFragment]);

  return (
    <aside
      ref={panelRef}
      id={`epub-toc-${docId}`}
      data-testid="epub-toc-sidebar"
      aria-label={t('epub_viewer.toc_heading')}
      className="ov-md-toc-panel flex min-h-0 min-w-0 shrink-0 flex-col bg-[var(--ov-chrome)] text-xs"
    >
      <div className="flex items-start gap-2.5 border-b border-[var(--ov-border-subtle)] px-3 pb-2.5 pt-2.5 ps-8">
        {coverUrl && (
          <img
            src={coverUrl}
            alt={book.title || fallbackTitle}
            className="h-14 w-10 shrink-0 rounded border border-[var(--ov-border-subtle)] object-cover"
          />
        )}
        <div className="min-w-0 flex-1 wrap-anywhere">
          <div className="font-medium text-[var(--ov-fg)]">{book.title || fallbackTitle}</div>
          {book.author && <div className="mt-0.5 text-[var(--ov-muted)]">{book.author}</div>}
          {book.publisher && (
            <div className="mt-0.5 text-[11px] text-[var(--ov-muted)]">{book.publisher}</div>
          )}
        </div>
      </div>

      {/* Sidebar Section Tabs: Contents / Bookmarks / Search */}
      <div className="flex items-center gap-1 border-b border-[var(--ov-border-subtle)] px-2 py-1.5">
        <button
          type="button"
          data-testid="epub-sidebar-tab-toc"
          onClick={() => onChangeSidebarTab('toc')}
          className={`ov-seg-item flex-1 truncate text-[11px] ${
            sidebarTab === 'toc' ? 'ov-seg-item-active' : ''
          }`}
        >
          {t('epub_viewer.toc_heading')}
        </button>
        <button
          type="button"
          data-testid="epub-sidebar-tab-bookmarks"
          onClick={() => onChangeSidebarTab('bookmarks')}
          className={`ov-seg-item flex-1 truncate text-[11px] ${
            sidebarTab === 'bookmarks' ? 'ov-seg-item-active' : ''
          }`}
        >
          {t('epub_viewer.sidebar_bookmarks')} ({bookmarks.length})
        </button>
        <button
          type="button"
          data-testid="epub-sidebar-tab-search"
          onClick={() => onChangeSidebarTab('search')}
          className={`ov-seg-item flex-1 truncate text-[11px] ${
            sidebarTab === 'search' ? 'ov-seg-item-active' : ''
          }`}
        >
          {t('epub_viewer.sidebar_search')} ({searchHits.length})
        </button>
      </div>

      {sidebarTab === 'toc' && (
        <>
          {book.toc.length >= 4 && (
            <div className="border-b border-[var(--ov-border-subtle)] px-2 py-1.5">
              <input
                type="text"
                data-testid="epub-toc-filter-input"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={t('epub_viewer.toc_filter_placeholder')}
                className="ov-input h-6 w-full text-[11px]"
              />
            </div>
          )}

          <nav className="min-h-0 flex-1 overflow-y-auto p-2">
            <ul className="flex flex-col gap-0.5">
              {filteredToc.map((item, idx) => {
                const active = hasExactFragmentMatch
                  ? item.spine_index === activeSpineIndex && item.fragment === activeFragment
                  : item.spine_index === activeSpineIndex && item.fragment === null;
                return (
                  <li key={`${item.spine_index}-${item.fragment ?? ''}-${idx}`}>
                    <button
                      type="button"
                      aria-current={active ? 'location' : undefined}
                      onClick={() => onSelectToc(item)}
                      style={{ paddingInlineStart: `${Math.max(0, item.level - 1) * 12 + 8}px` }}
                      className={`w-full rounded py-1 pe-2 text-start wrap-anywhere transition-colors hover:bg-[var(--ov-surface)] ${
                        active
                          ? 'bg-[var(--ov-accent-soft)] font-medium text-[var(--ov-fg)]'
                          : 'text-[var(--ov-muted)] hover:text-[var(--ov-fg)]'
                      }`}
                    >
                      {item.title}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
        </>
      )}

      {sidebarTab === 'bookmarks' && (
        <div data-testid="epub-bookmarks-panel" className="flex min-h-0 flex-1 flex-col">
          <div className="border-b border-[var(--ov-border-subtle)] p-2">
            <button
              type="button"
              data-testid="epub-add-bookmark-btn"
              onClick={onAddCurrentBookmark}
              className="ov-btn-ghost w-full justify-center border border-[var(--ov-border)] bg-[var(--ov-bg)] py-1 text-[11px]"
            >
              + {t('epub_viewer.bookmark_add')}
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {bookmarks.length === 0 ? (
              <div className="px-2 py-4 text-center text-[11px] text-[var(--ov-muted)]">
                {t('epub_viewer.bookmarks_empty')}
              </div>
            ) : (
              <ul className="flex flex-col gap-1">
                {bookmarks.map((bm) => (
                  <li
                    key={bm.id}
                    className="group flex items-start gap-1 rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectBookmark(bm)}
                      className="min-w-0 flex-1 text-start wrap-anywhere"
                    >
                      <div className="font-medium text-[var(--ov-fg)]">{bm.title}</div>
                      {bm.preview && (
                        <div className="mt-0.5 text-[11px] text-[var(--ov-muted)]">
                          {bm.preview}
                        </div>
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={t('epub_viewer.bookmark_delete')}
                      onClick={() => onDeleteBookmark(bm.id)}
                      className="ov-btn-ghost h-5 shrink-0 px-1 text-[10px] text-[var(--ov-muted)] hover:text-[var(--ov-danger)]"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {sidebarTab === 'search' && (
        <div data-testid="epub-search-results-panel" className="min-h-0 flex-1 overflow-y-auto p-2">
          {searchHits.length === 0 ? (
            <div className="px-2 py-4 text-center text-[11px] text-[var(--ov-muted)]">
              {t('epub_viewer.search_empty')}
            </div>
          ) : (
            <ul className="flex flex-col gap-1">
              {searchHits.map((hit, idx) => {
                const active = idx === activeSearchHitIndex;
                return (
                  <li key={`${hit.spine_index}-${hit.block_index}-${hit.occurrence_in_block}-${idx}`}>
                    <button
                      type="button"
                      onClick={() => onSelectSearchHit(idx)}
                      className={`w-full rounded border p-1.5 text-start wrap-anywhere transition-colors ${
                        active
                          ? 'border-[var(--ov-fg)] bg-[var(--ov-accent-soft)]'
                          : 'border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] hover:bg-[var(--ov-surface)]'
                      }`}
                    >
                      <div className="text-[10px] font-medium text-[var(--ov-muted)]">
                        {hit.chapter_title}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--ov-fg)]">{hit.snippet}</div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </aside>
  );
}
