import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engineClient } from '../../services/engineClient';
import type { DocBookmarkItem } from '../../types/engine';
import { formatInteger } from './epubFormat';
import { formatEpubCfi } from './epubPagination';

interface EpubBookmarksOptions {
  docId: number;
  chapterTitle: string | undefined;
  navigateWithHistory: (
    targetSpine: number,
    targetBlock?: number,
    targetFragment?: string | null,
  ) => void;
}

/** Saved bookmarks of the book: listing, adding (whole block or selection), jumping, deleting. */
export function useEpubBookmarks({ docId, chapterTitle, navigateWithHistory }: EpubBookmarksOptions) {
  const { t, i18n } = useTranslation('common');
  const [bookmarks, setBookmarks] = useState<DocBookmarkItem[]>([]);

  // Load persisted SQLite bookmarks with hydrated previews
  useEffect(() => {
    let cancelled = false;
    void engineClient
      .docListBookmarks(docId)
      .then((items) => {
        if (!cancelled) setBookmarks(items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [docId]);

  const handleAddBookmark = useCallback(
    async (targetSpine: number, targetBlock: number, charOffset = 0, customLabel?: string) => {
      const chTitle =
        chapterTitle ||
        t('epub_viewer.bookmark_untitled_chapter', {
          index: formatInteger(i18n.language, targetSpine + 1),
        });
      const title = customLabel?.trim()
        ? t('epub_viewer.bookmark_title_with_excerpt', {
            chapter: chTitle,
            excerpt: customLabel.trim().slice(0, 48),
          })
        : chTitle;
      const saved = await engineClient.docUpsertBookmark(docId, null, title, {
        kind: 'epub_cfi',
        spine_index: targetSpine,
        cfi: formatEpubCfi(targetSpine, targetBlock, charOffset),
      });
      setBookmarks((prev) => {
        const filtered = prev.filter((b) => b.id !== saved.id);
        return [...filtered, saved];
      });
    },
    [docId, chapterTitle, t, i18n.language],
  );

  const handleSelectBookmark = useCallback(
    async (bm: DocBookmarkItem) => {
      if (bm.anchor.kind !== 'epub_cfi') return;
      const resolved = await engineClient.epubResolveCfi(docId, bm.anchor.cfi);
      navigateWithHistory(resolved.spine_index, resolved.block_index, resolved.fragment ?? null);
    },
    [docId, navigateWithHistory],
  );

  const handleDeleteBookmark = useCallback(
    async (bookmarkId: string) => {
      await engineClient.docDeleteBookmark(docId, bookmarkId);
      setBookmarks((prev) => prev.filter((b) => b.id !== bookmarkId));
    },
    [docId],
  );

  return { bookmarks, handleAddBookmark, handleSelectBookmark, handleDeleteBookmark };
}
