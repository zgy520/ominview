import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  AdSlotConfig,
  AnchorCoordinate,
  DocBookmarkItem,
  DocOpenResponse,
  EngineEventPayload,
  EntitlementStatus,
  EpubBookInfo,
  EpubChapterContent,
  EpubResolvedLocation,
  FilterCombineMode,
  GlobalHotkeyStatus,
  ImageDocumentInfo,
  ImageSiblingItem,
  OfficeDocumentInfo,
  PdfContentBox,
  PdfDocumentAnnotationItem,
  PdfDocumentInfo,
  PdfPageAnnotation,
  PdfPageLink,
  PdfPrintResult,
  PdfRenderCrop,
  PdfRenderPriority,
  PdfSearchResponse,
  PdfTextSpan,
  PluginStatus,
  PptxSlideContent,
  RecentFileSummary,
  SheetRangeResponse,
  TextDocumentInfo,
  TextExcerptOptions,
  TextExcerptSource,
  TextExportExcerptResponse,
  TextFilterQuery,
  TextFilterSummary,
  TextFilteredViewportResponse,
  TextJsonChildrenResponse,
  TextJsonNodeSliceResponse,
  TextLineSlice,
  TextMinimapResponse,
  TextSaveExcerptResponse,
  TextTailPollResponse,
  TextTimeHistogramResponse,
  TextTimestampJumpResponse,
  TextViewportResponse,
} from '../types/engine';

let globalRequestSeq = 100;
const ASSET_SESSION_NONCE = Date.now().toString(36);

/** Monotonic cross-tab request ID generator preventing cancellation ID collisions between tabs. */
export function nextEngineRequestId(): number {
  globalRequestSeq += 1;
  return globalRequestSeq;
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function decodeRgbaBinaryPayload(
  raw: ArrayBuffer | number[],
): { width: number; height: number; rgba: Uint8ClampedArray } | null {
  const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw);
  if (bytes.byteLength < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const expected = width * height * 4;
  if (width === 0 || height === 0 || bytes.byteLength < 8 + expected) return null;
  return {
    width,
    height,
    rgba: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + 8, expected),
  };
}

function isWindowsWebViewOrigin(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.location.hostname === 'tauri.localhost' ||
      window.location.protocol === 'http:' ||
      navigator.userAgent.includes('Windows'))
  );
}

export function buildImageAssetUrl(docId: number, assetPath: string): string {
  const normalized = assetPath.replace(/^\/+/, '');
  if (isWindowsWebViewOrigin()) {
    return `http://omniview-asset.localhost/image/${docId}/${normalized}`;
  }
  return `omniview-asset://localhost/image/${docId}/${normalized}`;
}

export interface PdfPageAssetOptions {
  rotation?: number;
  crop?: PdfRenderCrop | null;
  priority?: PdfRenderPriority;
}

export function buildPdfPageAssetUrl(
  docId: number,
  pageIndex: number,
  scale: number,
  requestId = 0,
  options?: PdfPageAssetOptions,
): string {
  const params: string[] = [`scale=${scale.toFixed(2)}`];
  const rot = options?.rotation ? ((options.rotation % 360) + 360) % 360 : 0;
  if (rot !== 0) {
    params.push(`rot=${rot}`);
  }
  if (options?.crop) {
    const c = options.crop;
    params.push(
      `cx=${c.x.toFixed(4)}`,
      `cy=${c.y.toFixed(4)}`,
      `cw=${c.w.toFixed(4)}`,
      `ch=${c.h.toFixed(4)}`,
    );
  }
  if (options?.priority && options.priority !== 'high') {
    params.push(`pri=${options.priority}`);
  }
  if (requestId > 0) {
    params.push(`req=${requestId}`);
  }
  params.push(`s=${ASSET_SESSION_NONCE}`);
  const q = params.join('&');
  if (isWindowsWebViewOrigin()) {
    return `http://omniview-asset.localhost/pdf/${docId}/page/${pageIndex}?${q}`;
  }
  return `omniview-asset://localhost/pdf/${docId}/page/${pageIndex}?${q}`;
}

export function buildOfficeMediaAssetUrl(docId: number, mediaId: string): string {
  const safeId = encodeURIComponent(mediaId);
  if (isWindowsWebViewOrigin()) {
    return `http://omniview-asset.localhost/office/${docId}/media/${safeId}`;
  }
  return `omniview-asset://localhost/office/${docId}/media/${safeId}`;
}

export function buildMarkdownLocalImageUrl(docId: number, relPath: string): string {
  const clean = relPath
    .replace(/^omniview-md-rel:\/\//i, '')
    .replace(/^\/+/, '');
  const encodedPath = clean
    .split('/')
    .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
    .join('/');
  if (isWindowsWebViewOrigin()) {
    return `http://omniview-asset.localhost/md-img/${docId}/${encodedPath}`;
  }
  return `omniview-asset://localhost/md-img/${docId}/${encodedPath}`;
}

export function rewriteEpubResourceUrls(html: string, docId: number): string {
  const targetPrefix = isWindowsWebViewOrigin()
    ? `http://omniview-epub.localhost/${docId}/`
    : `omniview-epub://localhost/${docId}/`;
  return html.replaceAll('omniview-epub://res/', targetPrefix);
}

export const engineClient = {
  async takeLaunchFileUri(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>('take_launch_file_uri');
  },

  async pickFileUri(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>('pick_file_uri');
  },

  async pickFileUris(): Promise<string[]> {
    if (!isTauriRuntime()) return [];
    return invoke<string[]>('pick_file_uris');
  },

  async openExternalUrl(url: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('open_external_url', { url });
  },

  async revealInFileManager(uri: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('reveal_in_file_manager', { uri });
  },

  async windowMinimize(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('window_minimize');
  },

  async windowToggleMaximize(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('window_toggle_maximize');
  },

  async windowClose(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('window_close');
  },

  async docOpen(uri: string): Promise<DocOpenResponse> {
    if (!isTauriRuntime()) {
      throw new Error('UNSUPPORTED_URI_SCHEME');
    }
    return invoke<DocOpenResponse>('doc_open', { uri });
  },

  async docClose(docId: number): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('doc_close', { docId });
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

  async textGetInfo(docId: number): Promise<TextDocumentInfo> {
    return invoke<TextDocumentInfo>('text_get_info', { docId });
  },

  async textReadViewport(
    docId: number,
    startLine: number,
    lineCount: number,
    colStart = 0,
    maxCols = 240,
  ): Promise<TextViewportResponse> {
    return invoke<TextViewportResponse>('text_read_viewport', {
      docId,
      startLine,
      lineCount,
      colStart,
      maxCols,
    });
  },

  async textSetEncoding(docId: number, encodingName: string): Promise<TextDocumentInfo> {
    return invoke<TextDocumentInfo>('text_set_encoding', { docId, encodingName });
  },

  async textRenderMarkdown(docId: number): Promise<string> {
    return invoke<string>('text_render_markdown', { docId });
  },

  async textSearch(
    docId: number,
    query: string,
    caseSensitive: boolean,
    requestId: number,
    useRegex = false,
    exclude = '',
    multi?: {
      includeTerms?: string[];
      excludeTerms?: string[];
      includeMode?: FilterCombineMode;
    },
  ): Promise<void> {
    await invoke('text_search', {
      docId,
      query,
      caseSensitive,
      requestId,
      useRegex,
      exclude,
      ...(multi?.includeTerms && multi.includeTerms.length > 0
        ? { includeTerms: multi.includeTerms }
        : {}),
      ...(multi?.excludeTerms && multi.excludeTerms.length > 0
        ? { excludeTerms: multi.excludeTerms }
        : {}),
      ...(multi?.includeMode === 'any' ? { includeMode: 'any' } : {}),
    });
  },

  async textFilterApply(
    docId: number,
    query: TextFilterQuery,
    requestId: number,
  ): Promise<TextFilterSummary> {
    return invoke<TextFilterSummary>('text_filter_apply', {
      docId,
      query,
      requestId,
    });
  },

  async textFilterStatus(docId: number): Promise<TextFilterSummary> {
    if (!isTauriRuntime()) {
      return {
        active: false,
        matched_lines: 0,
        scanned_lines: 0,
        level_counts: { error: 0, warn: 0, info: 0, debug: 0, other: 0 },
        truncated: false,
        attached_stack_lines: 0,
        scanning: false,
      };
    }
    return invoke<TextFilterSummary>('text_filter_status', { docId });
  },

  async textReadFilteredViewport(
    docId: number,
    startIndex: number,
    lineCount: number,
    colStart = 0,
    maxCols = 240,
  ): Promise<TextFilteredViewportResponse> {
    return invoke<TextFilteredViewportResponse>('text_read_filtered_viewport', {
      docId,
      startIndex,
      lineCount,
      colStart,
      maxCols,
    });
  },

  async textReadContextLines(
    docId: number,
    centerLine: number,
    before = 5,
    after = 5,
    colStart = 0,
    maxCols = 240,
  ): Promise<TextLineSlice[]> {
    return invoke<TextLineSlice[]>('text_read_context_lines', {
      docId,
      centerLine,
      before,
      after,
      colStart,
      maxCols,
    });
  },

  async textReadLines(
    docId: number,
    lineNumbers: number[],
    colStart = 0,
    maxCols = 320,
  ): Promise<TextLineSlice[]> {
    if (!isTauriRuntime() || lineNumbers.length === 0) return [];
    return invoke<TextLineSlice[]>('text_read_lines', {
      docId,
      lineNumbers,
      colStart,
      maxCols,
    });
  },

  async textReadFullLine(
    docId: number,
    lineNumber: number,
    maxBytes = 512 * 1024,
  ): Promise<TextLineSlice | null> {
    if (!isTauriRuntime()) return null;
    return invoke<TextLineSlice | null>('text_read_full_line', {
      docId,
      lineNumber,
      maxBytes,
    });
  },

  async textJsonInspectChildren(
    docId: number,
    startByte = 0,
    endByte = 0,
    offset = 0,
    limit = 200,
  ): Promise<TextJsonChildrenResponse> {
    return invoke<TextJsonChildrenResponse>('text_json_inspect_children', {
      docId,
      startByte,
      endByte,
      offset,
      limit,
    });
  },

  async textJsonReadNode(
    docId: number,
    startByte: number,
    endByte: number,
    maxBytes = 512 * 1024,
  ): Promise<TextJsonNodeSliceResponse> {
    return invoke<TextJsonNodeSliceResponse>('text_json_read_node', {
      docId,
      startByte,
      endByte,
      maxBytes,
    });
  },

  async textPollTail(docId: number): Promise<TextTailPollResponse> {
    return invoke<TextTailPollResponse>('text_poll_tail', { docId });
  },

  async textJumpTimestamp(docId: number, query: string): Promise<TextTimestampJumpResponse> {
    if (!isTauriRuntime()) {
      return { found: false, line_number: 0, matched_timestamp: null, exact: false };
    }
    return invoke<TextTimestampJumpResponse>('text_jump_timestamp', { docId, query });
  },

  async textGetMinimap(
    docId: number,
    bucketCount = 96,
    requestId = 1,
  ): Promise<TextMinimapResponse> {
    if (!isTauriRuntime()) {
      return { total_lines: 0, buckets: [], sampled: false };
    }
    return invoke<TextMinimapResponse>('text_get_minimap', {
      docId,
      bucketCount,
      requestId,
    });
  },

  async textGetTimeHistogram(
    docId: number,
    bucketCount = 48,
    requestId = 1,
    opts?: {
      startTsMs?: number | null;
      endTsMs?: number | null;
      useActiveFilter?: boolean;
    },
  ): Promise<TextTimeHistogramResponse> {
    if (!isTauriRuntime()) {
      return {
        has_timestamps: false,
        min_ms: null,
        max_ms: null,
        buckets: [],
        sampled: false,
        total_matched: 0,
        total_errors: 0,
        total_warns: 0,
        filtered: false,
        peak_error_bucket_idx: null,
        peak_total_bucket_idx: null,
        largest_gap_start_idx: null,
        largest_gap_end_idx: null,
      };
    }
    return invoke<TextTimeHistogramResponse>('text_get_time_histogram', {
      docId,
      bucketCount,
      requestId,
      ...(opts?.startTsMs != null ? { startTsMs: opts.startTsMs } : {}),
      ...(opts?.endTsMs != null ? { endTsMs: opts.endTsMs } : {}),
      ...(opts?.useActiveFilter ? { useActiveFilter: true } : {}),
    });
  },

  async textBuildExcerpt(
    docId: number,
    source: TextExcerptSource,
    bookmarkLines: number[],
    sanitize: boolean,
    maxLines = 10000,
    options?: TextExcerptOptions,
  ): Promise<TextExportExcerptResponse> {
    if (!isTauriRuntime()) {
      return { content: '', line_count: 0, redacted_count: 0, truncated: false };
    }
    return invoke<TextExportExcerptResponse>('text_build_excerpt', {
      docId,
      source,
      bookmarkLines,
      sanitize,
      maxLines,
      ...(options ? { options } : {}),
    });
  },

  async textFindNext(
    docId: number,
    query: string,
    fromLine: number,
    backward = false,
    caseSensitive = false,
  ): Promise<number | null> {
    if (!isTauriRuntime()) {
      return null;
    }
    return invoke<number | null>('text_find_next', {
      docId,
      query,
      fromLine,
      backward,
      caseSensitive,
    });
  },

  async textSaveExcerptFile(
    docId: number,
    source: TextExcerptSource,
    bookmarkLines: number[],
    sanitize: boolean,
    defaultName: string,
    maxLines = 10000,
    options?: TextExcerptOptions,
  ): Promise<TextSaveExcerptResponse> {
    if (!isTauriRuntime()) {
      return { saved: false, line_count: 0, redacted_count: 0, truncated: false };
    }
    return invoke<TextSaveExcerptResponse>('text_save_excerpt_file', {
      docId,
      source,
      bookmarkLines,
      sanitize,
      maxLines,
      defaultName,
      ...(options ? { options } : {}),
    });
  },

  async imageGetInfo(docId: number): Promise<ImageDocumentInfo> {
    return invoke<ImageDocumentInfo>('image_get_info', { docId });
  },

  async imageListSiblings(docId: number): Promise<ImageSiblingItem[]> {
    return invoke<ImageSiblingItem[]>('image_list_siblings', { docId });
  },

  async imagePrefetch(uris: string[]): Promise<void> {
    if (!isTauriRuntime() || uris.length === 0) return;
    await invoke('image_prefetch', { uris });
  },

  async epubGetBookInfo(docId: number): Promise<EpubBookInfo> {
    return invoke<EpubBookInfo>('epub_get_book_info', { docId });
  },

  async epubReadChapter(docId: number, spineIndex: number): Promise<EpubChapterContent> {
    return invoke<EpubChapterContent>('epub_read_chapter', { docId, spineIndex });
  },

  async epubResolveCfi(docId: number, cfi: string): Promise<EpubResolvedLocation> {
    return invoke<EpubResolvedLocation>('epub_resolve_cfi', { docId, cfi });
  },

  async pluginStatus(pluginId: string): Promise<PluginStatus> {
    return invoke<PluginStatus>('plugin_status', { pluginId });
  },

  async pluginInstall(
    pluginId: string,
    localSourceUri: string | null = null,
  ): Promise<PluginStatus> {
    return invoke<PluginStatus>('plugin_install', { pluginId, localSourceUri });
  },

  async pdfGetInfo(docId: number): Promise<PdfDocumentInfo> {
    return invoke<PdfDocumentInfo>('pdf_get_info', { docId });
  },

  async pdfUnlock(docId: number, password: string): Promise<PdfDocumentInfo> {
    return invoke<PdfDocumentInfo>('pdf_unlock', { docId, password });
  },

  async pdfPrefetchPages(
    docId: number,
    pageIndices: number[],
    scale: number,
    rotationDeg = 0,
  ): Promise<void> {
    if (!isTauriRuntime() || pageIndices.length === 0) return;
    await invoke('pdf_prefetch_pages', { docId, pageIndices, scale, rotationDeg });
  },

  async pdfGetPageText(docId: number, pageIndex: number): Promise<PdfTextSpan[]> {
    return invoke<PdfTextSpan[]>('pdf_get_page_text', { docId, pageIndex });
  },

  async pdfGetPageContentBox(docId: number, pageIndex: number): Promise<PdfContentBox> {
    if (!isTauriRuntime()) {
      return { x: 0, y: 0, w: 1, h: 1 };
    }
    return invoke<PdfContentBox>('pdf_get_page_content_box', { docId, pageIndex });
  },

  async pdfGetPageLinks(docId: number, pageIndex: number): Promise<PdfPageLink[]> {
    if (!isTauriRuntime()) return [];
    return invoke<PdfPageLink[]>('pdf_get_page_links', { docId, pageIndex });
  },

  async pdfGetPageAnnotations(docId: number, pageIndex: number): Promise<PdfPageAnnotation[]> {
    if (!isTauriRuntime()) return [];
    return invoke<PdfPageAnnotation[]>('pdf_get_page_annotations', { docId, pageIndex });
  },

  async pdfListAllAnnotations(
    docId: number,
    requestId: number,
  ): Promise<PdfDocumentAnnotationItem[]> {
    if (!isTauriRuntime()) return [];
    return invoke<PdfDocumentAnnotationItem[]>('pdf_list_all_annotations', {
      docId,
      requestId,
    });
  },

  async pdfSaveAttachment(docId: number, index: number): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('pdf_save_attachment', { docId, index });
  },

  async pdfOpenAttachment(docId: number, index: number): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string>('pdf_open_attachment', { docId, index });
  },

  async pdfPrintDocument(docId: number, currentPage: number): Promise<PdfPrintResult> {
    if (!isTauriRuntime()) {
      return { printed: false, pages_printed: 0, restricted: false };
    }
    return invoke<PdfPrintResult>('pdf_print_document', { docId, currentPage });
  },

  async pdfSearch(
    docId: number,
    query: string,
    caseSensitive: boolean,
    requestId: number,
  ): Promise<void> {
    await invoke('pdf_search', { docId, query, caseSensitive, requestId });
  },

  async pdfSearchDetailed(
    docId: number,
    query: string,
    caseSensitive: boolean,
    wholeWord: boolean,
    requestId: number,
  ): Promise<PdfSearchResponse> {
    if (!isTauriRuntime()) {
      return { total_matches: 0, truncated: false, matches: [] };
    }
    return invoke<PdfSearchResponse>('pdf_search_detailed', {
      docId,
      query,
      caseSensitive,
      wholeWord,
      requestId,
    });
  },

  async officeGetInfo(docId: number): Promise<OfficeDocumentInfo> {
    return invoke<OfficeDocumentInfo>('office_get_info', { docId });
  },

  async officeSheetRange(
    docId: number,
    sheetIndex: number,
    rowStart: number,
    rowCount: number,
    colStart: number,
    colCount: number,
  ): Promise<SheetRangeResponse> {
    return invoke<SheetRangeResponse>('office_sheet_range', {
      docId,
      sheetIndex,
      rowStart,
      rowCount,
      colStart,
      colCount,
    });
  },

  async officeGetSlide(docId: number, slideIndex: number): Promise<PptxSlideContent> {
    return invoke<PptxSlideContent>('office_get_slide', { docId, slideIndex });
  },

  async entitlementStatus(): Promise<EntitlementStatus> {
    if (!isTauriRuntime()) {
      return { tier: 'free', offline_grace_active: false };
    }
    return invoke<EntitlementStatus>('entitlement_status');
  },

  async entitlementApplyToken(tokenJson: string): Promise<EntitlementStatus> {
    return invoke<EntitlementStatus>('entitlement_apply_token', { tokenJson });
  },

  async entitlementClearToken(): Promise<EntitlementStatus> {
    return invoke<EntitlementStatus>('entitlement_clear_token');
  },

  async prefsGet<T = unknown>(key: string): Promise<T | null> {
    if (!isTauriRuntime()) return null;
    return invoke<T | null>('prefs_get', { key });
  },

  async prefsSet(key: string, value: unknown): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('prefs_set', { key, value });
  },

  async adSlotConfig(): Promise<AdSlotConfig> {
    if (!isTauriRuntime()) {
      return { enabled: true, delay_ms: 1500, consent_required: false, payload_ready: true };
    }
    return invoke<AdSlotConfig>('ad_slot_config');
  },

  async onOpenExternalUri(handler: (uri: string) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<string>('omniview://open-external-uri', (e) => {
      handler(e.payload);
    });
  },

  async onDragState(handler: (dragging: boolean) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<boolean>('omniview://drag-state', (e) => {
      handler(Boolean(e.payload));
    });
  },

  async onEngineEvent(handler: (event: EngineEventPayload) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<EngineEventPayload>('omniview://engine-event', (e) => {
      handler(e.payload);
    });
  },

  async captureWindowSnapshot(): Promise<{ width: number; height: number; rgba: Uint8ClampedArray } | null> {
    if (!isTauriRuntime()) return null;
    const raw = await invoke<ArrayBuffer | number[]>('capture_window_snapshot');
    return decodeRgbaBinaryPayload(raw);
  },

  async triggerSystemSnapshot(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    await invoke('trigger_system_snapshot');
    return true;
  },

  async takePendingScreenSnapshot(): Promise<{ width: number; height: number; rgba: Uint8ClampedArray } | null> {
    if (!isTauriRuntime()) return null;
    const raw = await invoke<ArrayBuffer | number[]>('take_pending_screen_snapshot');
    return decodeRgbaBinaryPayload(raw);
  },

  async closeSnapshotOverlay(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('close_snapshot_overlay');
  },

  async onScreenSnapshotReady(handler: (seq: number) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<number>('omniview://screen-snapshot-ready', (event) => {
      handler(event.payload);
    });
  },

  async getSnapshotHotkeyStatus(): Promise<GlobalHotkeyStatus> {
    if (!isTauriRuntime()) {
      return {
        shortcut: 'Ctrl+Shift+A',
        enabled: true,
        registered: false,
        conflict: false,
        supported: false,
      };
    }
    return invoke<GlobalHotkeyStatus>('snapshot_hotkey_status');
  },

  async setSnapshotHotkey(shortcut: string): Promise<GlobalHotkeyStatus> {
    if (!isTauriRuntime()) {
      const enabled = shortcut !== '' && shortcut.toLowerCase() !== 'off';
      return {
        shortcut: enabled ? shortcut : '',
        enabled,
        registered: false,
        conflict: false,
        supported: false,
      };
    }
    return invoke<GlobalHotkeyStatus>('snapshot_set_hotkey', { shortcut });
  },

  async copySnapshotToClipboard(
    width: number,
    height: number,
    rgba: Uint8ClampedArray,
  ): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    const payload = new Uint8Array(8 + rgba.byteLength);
    const view = new DataView(payload.buffer);
    view.setUint32(0, width, true);
    view.setUint32(4, height, true);
    payload.set(rgba, 8);
    await invoke('copy_snapshot_to_clipboard', payload);
    return true;
  },

  async saveSnapshotPng(pngBytes: Uint8Array): Promise<boolean | null> {
    if (!isTauriRuntime()) return null;
    return invoke<boolean>('save_snapshot_png', pngBytes);
  },

  async onCloseRequested(handler: () => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen('omniview://close-requested', () => {
      handler();
    });
  },
};
