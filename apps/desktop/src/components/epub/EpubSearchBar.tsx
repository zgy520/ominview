import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

interface EpubSearchBarProps {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  scope: 'book' | 'chapter';
  searching: boolean;
  hitCount: number;
  truncated: boolean;
  activeIndex: number;
  onQueryChange: (q: string) => void;
  onToggleCaseSensitive: () => void;
  onToggleWholeWord: () => void;
  onToggleScope: () => void;
  onStepHit: (delta: number) => void;
  onOpenResultsSidebar: () => void;
  onClose: () => void;
}

export function EpubSearchBar({
  inputRef,
  query,
  caseSensitive,
  wholeWord,
  scope,
  searching,
  hitCount,
  truncated,
  activeIndex,
  onQueryChange,
  onToggleCaseSensitive,
  onToggleWholeWord,
  onToggleScope,
  onStepHit,
  onOpenResultsSidebar,
  onClose,
}: EpubSearchBarProps) {
  const { t } = useTranslation('common');
  const countLabel = truncated ? `${hitCount}+` : String(hitCount);

  return (
    <div data-testid="epub-search-bar" className="ov-searchbar">
      <input
        ref={inputRef}
        data-testid="epub-search-input"
        type="search"
        value={query}
        placeholder={t('epub_viewer.search_placeholder')}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onStepHit(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
        className="ov-input"
      />
      <button
        type="button"
        data-testid="epub-search-case"
        title={t('epub_viewer.search_case_sensitive')}
        onClick={onToggleCaseSensitive}
        className={`ov-btn-ghost font-mono text-[11px] ${
          caseSensitive ? 'ov-btn-ghost-active' : ''
        }`}
      >
        Aa
      </button>
      <button
        type="button"
        data-testid="epub-search-whole-word"
        title={t('epub_viewer.search_whole_word')}
        onClick={onToggleWholeWord}
        className={`ov-btn-ghost font-mono text-[11px] ${
          wholeWord ? 'ov-btn-ghost-active' : ''
        }`}
      >
        \b
      </button>
      <button
        type="button"
        data-testid="epub-search-scope"
        onClick={onToggleScope}
        className="ov-btn-ghost text-[11px]"
      >
        {t(scope === 'chapter' ? 'epub_viewer.search_scope_chapter' : 'epub_viewer.search_scope_book')}
      </button>
      <span
        data-testid="epub-search-status"
        className="ov-num font-mono text-[11px] text-[var(--ov-muted)]"
      >
        {searching
          ? t('epub_viewer.search_searching')
          : t('epub_viewer.search_matches', {
              current: hitCount > 0 ? activeIndex + 1 : 0,
              total: countLabel,
            })}
      </span>
      <button
        type="button"
        disabled={hitCount === 0}
        onClick={() => onStepHit(-1)}
        className="ov-btn-ghost"
      >
        ↑
      </button>
      <button
        type="button"
        disabled={hitCount === 0}
        onClick={() => onStepHit(1)}
        className="ov-btn-ghost"
      >
        ↓
      </button>
      {hitCount > 0 && (
        <button
          type="button"
          data-testid="epub-search-results-btn"
          onClick={onOpenResultsSidebar}
          className="ov-btn-ghost text-[11px]"
        >
          {t('epub_viewer.sidebar_search')}
        </button>
      )}
      <button
        type="button"
        aria-label={t('epub_viewer.close')}
        onClick={onClose}
        className="ov-btn-ghost"
      >
        ✕
      </button>
    </div>
  );
}
