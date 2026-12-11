import { invoke } from '@tauri-apps/api/core';
import { CORE_COMMANDS, type DocOpenArgs, type DocOpenResponse as DocOpenWireResponse } from '../generated/core';
import type {
  AnchorCoordinate,
  DocBookmarkItem,
  DocOpenResponse,
  RecentFileSummary,
} from '../types/core';
import { isTauriRuntime } from './transport';

export const docClient = {
  async docOpen(uri: string): Promise<DocOpenResponse> {
    if (!isTauriRuntime()) {
      throw new Error('UNSUPPORTED_URI_SCHEME');
    }
    const args: DocOpenArgs = { uri };
    const response = await invoke<DocOpenWireResponse>(CORE_COMMANDS.docOpen, args);
    const state = response.view_state;
    return {
      ...response,
      view_state: state !== null && typeof state === 'object' && !Array.isArray(state) ? state : null,
    };
  },

  async docClose(docId: number): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('doc_close', { docId });
  },

  async docInvoke<T = unknown>(
    docId: number,
    action: string,
    payload: unknown = null,
    requestId = 0,
  ): Promise<T> {
    return invoke<T>(CORE_COMMANDS.docInvoke, {
      docId,
      action,
      payload,
      requestId,
    });
  },

  async providerInvoke<T = unknown>(
    viewerKind: string,
    action: string,
    payload: unknown = null,
    requestId = 0,
  ): Promise<T> {
    return invoke<T>('provider_invoke', {
      viewerKind,
      action,
      payload,
      requestId,
    });
  },

  async docSaveReadingState(
    docId: number,
    anchor: AnchorCoordinate | null,
    zoomScale = 1.0,
    viewState?: Record<string, unknown> | null,
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('doc_save_reading_state', {
      docId,
      anchor,
      zoomScale,
      ...(viewState !== undefined ? { viewState } : {}),
    });
  },

  async docListRecent(limit = 12): Promise<RecentFileSummary[]> {
    if (!isTauriRuntime()) return [];
    return invoke<RecentFileSummary[]>('doc_list_recent', { limit });
  },

  async docListBookmarks(docId: number): Promise<DocBookmarkItem[]> {
    if (!isTauriRuntime()) return [];
    return invoke<DocBookmarkItem[]>('doc_list_bookmarks', { docId });
  },

  async docUpsertBookmark(
    docId: number,
    bookmarkId: string | null,
    title: string,
    anchor: AnchorCoordinate,
  ): Promise<DocBookmarkItem> {
    if (!isTauriRuntime()) {
      const lineHint = anchor.kind === 'text_byte_range' ? (anchor.line_hint ?? 0) : 0;
      return {
        id: bookmarkId ?? `local-${lineHint}`,
        title,
        anchor,
        preview: null,
        stale: false,
        created_at: Math.floor(Date.now() / 1000),
      };
    }
    return invoke<DocBookmarkItem>('doc_upsert_bookmark', {
      docId,
      bookmarkId,
      title,
      anchor,
    });
  },

  async docDeleteBookmark(docId: number, bookmarkId: string): Promise<boolean> {
    if (!isTauriRuntime()) return true;
    return invoke<boolean>('doc_delete_bookmark', { docId, bookmarkId });
  },

  async docClearBookmarks(docId: number): Promise<number> {
    if (!isTauriRuntime()) return 0;
    return invoke<number>('doc_clear_bookmarks', { docId });
  },

  async requestCancel(requestId: number): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('request_cancel', { requestId });
  },
};
