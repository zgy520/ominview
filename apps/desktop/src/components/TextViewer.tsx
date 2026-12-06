import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CodeOutlinePanel } from './CodeOutlinePanel';
import { ConfigStructuredView } from './ConfigStructuredView';
import { CsvTableView } from './CsvTableView';
import { ExportExcerptDialog } from './ExportExcerptDialog';
import { GoToDialog } from './GoToDialog';
import { IgnoreRulesView } from './IgnoreRulesView';
import { JsonTreeView } from './JsonTreeView';
import { LogBookmarksPanel } from './LogBookmarksPanel';
import { LogHistogramPanel } from './LogHistogramPanel';
import { LogInspectorDrawer } from './LogInspectorDrawer';
import { LogMinimapRuler } from './LogMinimapRuler';
import { MarkdownViewerPane } from './MarkdownViewerPane';
import { ProseReaderView } from './ProseReaderView';
import { SearchResultsDrawer, type GroupedSearchHitRow } from './SearchResultsDrawer';
import { XmlTreeView } from './XmlTreeView';
import { TextContextMenu } from './text-viewer/TextContextMenu';
import { TextHighlightBar } from './text-viewer/TextHighlightBar';
import { TextLineViewport } from './text-viewer/TextLineViewport';
import { TextSearchFilterBar } from './text-viewer/TextSearchFilterBar';
import { TextViewerControls } from './text-viewer/TextViewerControls';
import {
  useTextBookmarksExport,
  type TextBookmarksActions,
} from './text-viewer/useTextBookmarksExport';
import { useTextTail, type TextTailActions } from './text-viewer/useTextTail';
import { engineClient } from '../services/engineClient';
import {
  useAppStore,
  type MarkdownWidthMode,
  type TabViewState,
  type TextViewMode,
} from '../store/appStore';
import { registerViewerFlusher } from '../utils/viewerFlush';
import { registerViewportFitController } from '../utils/viewportFitRegistry';
import type {
  AnchorCoordinate,
  DocBookmarkItem,
  DocOpenResponse,
  FilterCombineMode,
  TextDocumentInfo,
  TextFilterQuery,
  TextFilterSummary,
  TextLineSlice,
  TextMinimapResponse,
  TextTimeHistogramResponse,
  TimeHistogramBucket,
} from '../types/engine';
import type { HighlightRule, HighlightSlot } from '../utils/logHighlight';
import { extractCodeOutlineWithMeta } from '../utils/codeOutline';
import { FullTextStaleError, loadFullDocumentText } from '../utils/fullTextLoader';
import { detectConfigFormat } from '../utils/configParser';
import { extractJsTimestampMs } from '../utils/logTime';
import { isIgnoreFile as detectIgnoreFile } from '../utils/ignoreRules';
import { resolveSyntaxLanguage, type SyntaxLanguage } from '../utils/syntaxHighlight';
import { isXmlDocument } from '../utils/xmlParser';
import { resolveTextAdaptiveCapabilities } from '../utils/textDocumentProfile';
import {
  clearUnpinnedHistory,
  loadSearchHistory,
  recordSearchHistory,
  removeHistoryItem,
  saveSearchHistory,
  togglePinHistoryItem,
  type SearchHistoryItem,
  type SearchPreset,
} from '../utils/searchHistory';
import { groupStackTraces } from '../utils/stackTraceFold';
import {
  computeVirtualScrollMetrics,
  groupSupportedEncodings,
  parsePersistedTextViewState,
} from '../utils/textViewerHelpers';

const MAX_VIRTUAL_PX = 4_000_000;
const DEFAULT_VISIBLE_ROWS = 45;
const OVERSCAN_ROWS = 15;
const MAX_COLS = 8192;
const MAX_SEARCH_HITS = 10_000;
const MAX_JSON_TREE_BYTES = 4 * 1024 * 1024;
const MAX_IGNORE_VIEW_BYTES = 256 * 1024;
const MAX_RICH_TEXT_BYTES = 2 * 1024 * 1024;
// Line budgets for whole-document views; exceeding them shows the "too large" state, never a partial text.
const MAX_JSON_TREE_LINES = 100_000;
const MAX_IGNORE_VIEW_LINES = 20_000;
const MAX_RICH_TEXT_LINES = 50_000;

interface TextViewerProps {
  tab: DocOpenResponse;
}

export function TextViewer({ tab }: TextViewerProps) {
  const { t, i18n } = useTranslation('common');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const activeSearchIdRef = useRef<number>(0);
  const activeFilterIdRef = useRef<number>(0);
  const initializedRef = useRef<boolean>(false);
  const viewportSeqRef = useRef<number>(0);
  const needsScrollSyncRef = useRef<boolean>(true);
  const visibleRowsRef = useRef<number>(DEFAULT_VISIBLE_ROWS);
  const initialDetectedEncodingRef = useRef<string | null>(null);
  const lastScrollTopRef = useRef<number>(0);
  const programScrollTargetTopRef = useRef<number | null>(null);
  const pendingRevealRef = useRef<{ lineNumber: number; slot?: HighlightSlot } | null>(null);

  const savedView =
    useAppStore.getState().tabViewStates[tab.doc_id] ??
    parsePersistedTextViewState(tab.view_state);
  const initialLine =
    savedView?.startLine ??
    (tab.last_anchor?.kind === 'text_byte_range' && tab.last_anchor.line_hint != null
      ? Math.max(0, tab.last_anchor.line_hint)
      : 0);

  const [info, setInfo] = useState<TextDocumentInfo | null>(null);
  const [lines, setLines] = useState<TextLineSlice[]>([]);
  const [startLine, setStartLine] = useState<number>(initialLine);
  const [wrap, setWrap] = useState<boolean>(savedView?.wrap ?? false);
  const [fontSize, setFontSize] = useState<number>(savedView?.fontSize ?? 14);
  const [viewMode, setViewMode] = useState<TextViewMode>(savedView?.viewMode ?? 'source');
  const [markdownHtml, setMarkdownHtml] = useState<string>('');
  const [mdTocOpen, setMdTocOpen] = useState<boolean>(savedView?.mdTocOpen ?? true);
  const [mdTocCount, setMdTocCount] = useState<number>(0);
  const [mdWidthMode, setMdWidthMode] = useState<MarkdownWidthMode>(() => {
    if (savedView?.mdWidthMode) return savedView.mdWidthMode;
    return useAppStore.getState().defaultFitMode === 'fit_width' ? 'full' : 'standard';
  });
  const [mdReaderHitCount, setMdReaderHitCount] = useState<number>(0);
  const [mdReaderHitIdx, setMdReaderHitIdx] = useState<number>(0);
  const [csvHeaderLine, setCsvHeaderLine] = useState<string | null>(null);
  const [csvFilterQuery, setCsvFilterQuery] = useState<string>('');
  const [csvFilterPending, setCsvFilterPending] = useState<boolean>(false);
  const csvFilterTimerRef = useRef<number | null>(null);
  const [jsonRawText, setJsonRawText] = useState<string | null>(null);
  const [jsonLoading, setJsonLoading] = useState<boolean>(false);
  const [jsonTooLarge, setJsonTooLarge] = useState<boolean>(false);
  const [ignoreRawText, setIgnoreRawText] = useState<string | null>(null);
  const [ignoreLoading, setIgnoreLoading] = useState<boolean>(false);
  const [ignoreTooLarge, setIgnoreTooLarge] = useState<boolean>(false);
  const [richRawText, setRichRawText] = useState<string | null>(null);
  const [richLoading, setRichLoading] = useState<boolean>(false);
  const [richTooLarge, setRichTooLarge] = useState<boolean>(false);
  const [codeOutlineOpen, setCodeOutlineOpen] = useState<boolean>(false);
  const [selectedWord, setSelectedWord] = useState<string>('');
  const [viewportHeight, setViewportHeight] = useState<number>(600);

  const latestStateRef = useRef({
    startLine,
    wrap,
    fontSize,
    viewMode,
    firstLine: lines[0] ?? null,
    encodingOverride: null as string | null,
    foldAllStacks: false,
    collapsedStackHeads: [] as number[],
    expandedStackHeads: [] as number[],
    highlightRules: [] as HighlightRule[],
    searchOpen: false,
    searchMode: 'find' as 'find' | 'filter',
    searchQuery: '',
    excludeQuery: '',
    includeChips: [] as Array<{ id: string; term: string; enabled: boolean }>,
    excludeChips: [] as Array<{ id: string; term: string; enabled: boolean }>,
    includeMode: 'all' as FilterCombineMode,
    selectedLevels: [] as string[],
    includeStackTraces: true,
    caseSensitive: false,
    useRegex: false,
    selectedTimeRange: null as { startMs: number; endMs: number } | null,
    histogramZoomStack: [] as Array<{ startMs: number; endMs: number }>,
    histogramOpen: false,
    bookmarksOpen: false,
    resultsDrawerOpen: false,
    filterStartIndex: 0,
    focusedLineNumber: null as number | null,
    tailEnabled: false,
    forceLogMode: false,
    mdTocOpen: true,
    mdWidthMode: 'standard' as MarkdownWidthMode,
  });

  // Search & Filter state
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchMode, setSearchMode] = useState<'find' | 'filter'>('find');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [excludeQuery, setExcludeQuery] = useState<string>('');
  const [caseSensitive, setCaseSensitive] = useState<boolean>(false);
  const [useRegex, setUseRegex] = useState<boolean>(false);
  const [selectedLevels, setSelectedLevels] = useState<string[]>([]);
  const [includeStackTraces, setIncludeStackTraces] = useState<boolean>(true);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchHits, setSearchHits] = useState<AnchorCoordinate[]>([]);
  const [activeHitIdx, setActiveHitIdx] = useState<number>(0);
  const [searchScanning, setSearchScanning] = useState<boolean>(false);
  const [resultsDrawerOpen, setResultsDrawerOpen] = useState<boolean>(false);
  const [drawerCacheEpoch, setDrawerCacheEpoch] = useState<number>(0);
  const [searchHistory, setSearchHistory] = useState<SearchHistoryItem[]>(() =>
    loadSearchHistory(),
  );
  const [historyOpen, setHistoryOpen] = useState<boolean>(false);
  const [historyCycleIdx, setHistoryCycleIdx] = useState<number>(-1);
  const searchBarContainerRef = useRef<HTMLDivElement>(null);
  const searchDebounceRef = useRef<number | null>(null);
  const historyCommitTimerRef = useRef<number | null>(null);
  const pendingHitBatchRef = useRef<AnchorCoordinate[]>([]);
  const hitFlushTimerRef = useRef<number | null>(null);
  const closeSearchBarRef = useRef<() => void>(() => {});
  const altLActionRef = useRef<() => void>(() => {});

  // Filter view & inline context state
  interface FilterTermChip {
    id: string;
    term: string;
    enabled: boolean;
  }
  const [includeChips, setIncludeChips] = useState<FilterTermChip[]>([]);
  const [excludeChips, setExcludeChips] = useState<FilterTermChip[]>([]);
  const [includeMode, setIncludeMode] = useState<FilterCombineMode>('all');
  const filterChipSeqRef = useRef<number>(1);
  const [filterStartIndex, setFilterStartIndex] = useState<number>(0);
  const [filteredLines, setFilteredLines] = useState<TextLineSlice[]>([]);
  const [filterSummary, setFilterSummary] = useState<TextFilterSummary | null>(null);
  const [expandedContexts, setExpandedContexts] = useState<
    Record<number, { radius: number; lines: TextLineSlice[] }>
  >({});

  // Slice P1: Multi-keyword highlight slots, context menu, structured inspector, GoTo, minimap, stack folding
  const [highlightRules, setHighlightRules] = useState<HighlightRule[]>([]);
  const [newHighlightInput, setNewHighlightInput] = useState<string>('');
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    selectedText: string;
    line: TextLineSlice;
  } | null>(null);
  const [inspectedLine, setInspectedLine] = useState<TextLineSlice | null>(null);
  const [gotoOpen, setGotoOpen] = useState<boolean>(false);
  const [gotoError, setGotoError] = useState<string | null>(null);
  const [minimap, setMinimap] = useState<TextMinimapResponse | null>(null);
  const [foldAllStacks, setFoldAllStacks] = useState<boolean>(false);
  const [collapsedStackHeads, setCollapsedStackHeads] = useState<Set<number>>(new Set());
  const [expandedStackHeads, setExpandedStackHeads] = useState<Set<number>>(new Set());
  const minimapSeqRef = useRef<number>(900_000);

  // Slice P2: Time histogram, bookmarks with time delta, and sanitized excerpt export
  const [histogramOpen, setHistogramOpen] = useState<boolean>(false);
  const [histogram, setHistogram] = useState<TextTimeHistogramResponse | null>(null);
  const [histogramLoading, setHistogramLoading] = useState<boolean>(false);
  const [histogramZoomStack, setHistogramZoomStack] = useState<
    Array<{ startMs: number; endMs: number }>
  >([]);
  const [selectedTimeRange, setSelectedTimeRange] = useState<{
    startMs: number;
    endMs: number;
  } | null>(null);
  const histogramSeqRef = useRef<number>(950_000);
  const activeDocIdRef = useRef<number>(tab.doc_id);
  activeDocIdRef.current = tab.doc_id;
  const [focusedLine, setFocusedLine] = useState<TextLineSlice | null>(null);
  const [toolsMenuOpen, setToolsMenuOpen] = useState<boolean>(false);
  const [forceLogMode, setForceLogMode] = useState<boolean>(savedView?.forceLogMode ?? false);
  const toolsMenuWrapRef = useRef<HTMLDivElement | null>(null);

  const isCsvFilterActive =
    viewMode === 'csv_table' &&
    csvFilterQuery.trim().length > 0 &&
    Boolean(filterSummary?.active);
  const isFilterActive =
    (searchMode === 'filter' || isCsvFilterActive) && Boolean(filterSummary?.active);
  const isFilterScanning = isFilterActive && Boolean(filterSummary?.scanning);
  const lineHeight = Math.round(fontSize * 1.6);
  const totalLines = info?.total_lines ?? 0;
  const activeRowCount = isFilterActive ? (filterSummary?.matched_lines ?? 0) : totalLines;
  const activeStartRow = isFilterActive ? filterStartIndex : startLine;
  const scrollMetrics = computeVirtualScrollMetrics({
    activeRowCount,
    viewportHeight,
    lineHeight,
    wrap,
    overscanRows: OVERSCAN_ROWS,
    maxVirtualPx: MAX_VIRTUAL_PX,
  });
  const visibleRows = scrollMetrics.fittingRows;
  const fetchRows = scrollMetrics.fetchRows;
  const needsVirtualScroll = scrollMetrics.needsVirtualScroll;
  visibleRowsRef.current = visibleRows;
  const totalVirtualHeight = scrollMetrics.totalVirtualHeight;
  const maxScrollTop = scrollMetrics.maxScrollTop;
  const maxStartLine = scrollMetrics.maxStartLine;

  const tailActionsRef = useRef<TextTailActions>({
    scrollToTailEnd: () => {},
    loadViewport: async () => {},
    loadFilteredViewport: async () => {},
  });
  const {
    tailEnabled,
    tailPaused,
    setTailPaused,
    pendingTailLines,
    tailNotice,
    setTailNotice,
    resetTailForDocSwitch,
    handleToggleTail,
    handleResumeTail,
  } = useTextTail({
    docId: tab.doc_id,
    viewMode,
    activeRowCount,
    totalLines,
    visibleRows,
    visibleRowsRef,
    isFilterActive,
    filterSummary,
    needsScrollSyncRef,
    setViewMode,
    setInfo,
    setFilterSummary,
    setDrawerCacheEpoch,
    actionsRef: tailActionsRef,
    t,
  });

  const bookmarkActionsRef = useRef<TextBookmarksActions>({
    clearFilterViewState: () => {},
    jumpToLine: () => {},
  });
  const {
    bookmarks,
    bookmarksRef,
    bookmarksOpen,
    setBookmarksOpen,
    exportOpen,
    setExportOpen,
    exportStatusMsg,
    setExportStatusMsg,
    hydrateBookmarks,
    resetBookmarksForDocSwitch,
    handleToggleBookmark,
    handleStepBookmark,
    handleUpdateBookmarkNote,
    handleRemoveBookmark,
    handleClearBookmarks,
    handleCopyExcerpt,
    handleSaveExcerpt,
  } = useTextBookmarksExport({
    docId: tab.doc_id,
    title: tab.metadata.title,
    activeDocIdRef,
    isFilterActive,
    lines,
    filteredLines,
    focusedLine,
    startLine,
    viewMode,
    needsScrollSyncRef,
    setFocusedLine,
    setSearchMode,
    setViewMode,
    actionsRef: bookmarkActionsRef,
    t,
  });

  const currentEncodingOverride =
    info && initialDetectedEncodingRef.current && info.encoding !== initialDetectedEncodingRef.current
      ? info.encoding
      : null;
  latestStateRef.current = {
    startLine,
    wrap,
    fontSize,
    viewMode,
    firstLine: lines[0] ?? null,
    encodingOverride: currentEncodingOverride,
    foldAllStacks,
    collapsedStackHeads: Array.from(collapsedStackHeads).slice(0, 200),
    expandedStackHeads: Array.from(expandedStackHeads).slice(0, 200),
    highlightRules,
    searchOpen,
    searchMode,
    searchQuery,
    excludeQuery,
    includeChips,
    excludeChips,
    includeMode,
    selectedLevels,
    includeStackTraces,
    caseSensitive,
    useRegex,
    selectedTimeRange,
    histogramZoomStack,
    histogramOpen,
    bookmarksOpen,
    resultsDrawerOpen,
    filterStartIndex,
    focusedLineNumber: focusedLine?.line_number ?? null,
    tailEnabled,
    forceLogMode,
    mdTocOpen,
    mdWidthMode,
  };
  const skipNextFilterReloadRef = useRef<boolean>(false);
  const latestFilteredStateRef = useRef({
    filteredLinesLen: 0,
    filterStartIndex: 0,
  });
  latestFilteredStateRef.current = {
    filteredLinesLen: filteredLines.length,
    filterStartIndex,
  };

  const wheelPixelAccumRef = useRef<number>(0);
  const wheelStateRef = useRef({
    activeRowCount,
    visibleRows,
    activeStartRow,
    maxStartLine,
    maxScrollTop,
    lineHeight,
    isFilterActive,
    tailEnabled,
  });
  wheelStateRef.current = {
    activeRowCount,
    visibleRows,
    activeStartRow,
    maxStartLine,
    maxScrollTop,
    lineHeight,
    isFilterActive,
    tailEnabled,
  };

  const loadViewport = useCallback(
    async (line: number, col: number) => {
      const seq = ++viewportSeqRef.current;
      const resp = await engineClient.textReadViewport(
        tab.doc_id,
        line,
        fetchRows,
        col,
        MAX_COLS,
      );
      if (seq !== viewportSeqRef.current) return;
      setLines(resp.lines);
      setInfo((prev) =>
        prev
          ? {
              ...prev,
              total_lines: resp.total_lines,
              indexing_complete: resp.indexing_complete,
            }
          : prev,
      );
    },
    [tab.doc_id, fetchRows],
  );

  const loadFilteredViewport = useCallback(
    async (idx: number, col: number) => {
      const seq = ++viewportSeqRef.current;
      const resp = await engineClient.textReadFilteredViewport(
        tab.doc_id,
        idx,
        fetchRows,
        col,
        MAX_COLS,
      );
      if (seq !== viewportSeqRef.current) return;
      setFilteredLines(resp.lines);
      setFilterSummary((prev) =>
        prev
          ? {
              ...prev,
              matched_lines: resp.total_matched,
            }
          : prev,
      );
      setInfo((prev) => (prev ? { ...prev, total_lines: resp.total_lines } : prev));
    },
    [tab.doc_id, fetchRows],
  );

  // Initial load on document change
  useEffect(() => {
    let cancelled = false;
    initializedRef.current = false;
    needsScrollSyncRef.current = true;
    const currentSavedView =
      useAppStore.getState().tabViewStates[tab.doc_id] ??
      parsePersistedTextViewState(tab.view_state);
    const hasExplicitSavedViewMode =
      currentSavedView != null &&
      (useAppStore.getState().tabViewStates[tab.doc_id] != null ||
        typeof tab.view_state?.viewMode === 'string');
    const restoredLine =
      currentSavedView?.startLine ??
      (tab.last_anchor?.kind === 'text_byte_range' && tab.last_anchor.line_hint != null
        ? Math.max(0, tab.last_anchor.line_hint)
        : 0);
    const restoredMode: TextViewMode = currentSavedView?.viewMode ?? 'source';
    const restoredWrap = currentSavedView?.wrap ?? false;
    const restoredFontSize = currentSavedView?.fontSize ?? 14;
    const restoredEncodingOverride = currentSavedView?.encodingOverride ?? null;
    const restoredFoldAll = currentSavedView?.foldAllStacks ?? false;
    const restoredCollapsedHeads = currentSavedView?.collapsedStackHeads ?? [];
    const restoredExpandedHeads = currentSavedView?.expandedStackHeads ?? [];
    const restoredHighlights = currentSavedView?.highlightRules ?? [];
    const restoredSearchOpen = currentSavedView?.searchOpen ?? false;
    const restoredSearchMode: 'find' | 'filter' = currentSavedView?.searchMode ?? 'find';
    const restoredSearchQuery = currentSavedView?.searchQuery ?? '';
    const restoredExcludeQuery = currentSavedView?.excludeQuery ?? '';
    const restoredIncludeChips = (currentSavedView?.includeChips ?? []).map((c) => ({ ...c }));
    const restoredExcludeChips = (currentSavedView?.excludeChips ?? []).map((c) => ({ ...c }));
    const restoredIncludeMode: FilterCombineMode = currentSavedView?.includeMode ?? 'all';
    const restoredSelectedLevels = currentSavedView?.selectedLevels ?? [];
    const restoredKeepStacks = currentSavedView?.includeStackTraces ?? true;
    const restoredCaseSens = currentSavedView?.caseSensitive ?? false;
    const restoredUseRegex = currentSavedView?.useRegex ?? false;
    const restoredTimeRange = currentSavedView?.selectedTimeRange ?? null;
    const restoredZoomStack = currentSavedView?.histogramZoomStack ?? [];
    const restoredHistogramOpen = currentSavedView?.histogramOpen ?? false;
    const restoredBookmarksOpenPref = currentSavedView?.bookmarksOpen;
    const restoredResultsDrawerOpen = currentSavedView?.resultsDrawerOpen ?? false;
    const restoredFilterStartIndex = currentSavedView?.filterStartIndex ?? 0;
    const restoredFocusedLineNum = currentSavedView?.focusedLineNumber ?? null;
    const restoredTailEnabled = currentSavedView?.tailEnabled ?? false;
    const restoredForceLogMode = currentSavedView?.forceLogMode ?? false;
    const restoredMdTocOpen = currentSavedView?.mdTocOpen ?? true;
    const restoredMdWidthMode: MarkdownWidthMode = currentSavedView?.mdWidthMode ?? 'standard';

    filterChipSeqRef.current = Math.max(
      filterChipSeqRef.current,
      restoredIncludeChips.length + restoredExcludeChips.length + 1,
    );

    setStartLine(restoredLine);
    setWrap(restoredWrap);
    setFontSize(restoredFontSize);
    setViewMode(restoredMode);
    setMarkdownHtml('');
    setMdTocOpen(restoredMdTocOpen);
    setMdTocCount(0);
    setMdWidthMode(restoredMdWidthMode);
    setMdReaderHitCount(0);
    setMdReaderHitIdx(0);
    setCsvHeaderLine(null);
    setCsvFilterQuery('');
    setCsvFilterPending(false);
    if (csvFilterTimerRef.current !== null) {
      window.clearTimeout(csvFilterTimerRef.current);
      csvFilterTimerRef.current = null;
    }
    setJsonRawText(null);
    setJsonLoading(false);
    setJsonTooLarge(false);
    setIgnoreRawText(null);
    setIgnoreLoading(false);
    setIgnoreTooLarge(false);
    setRichRawText(null);
    setRichLoading(false);
    setRichTooLarge(false);
    setCodeOutlineOpen(false);
    setSelectedWord('');
    setSearchOpen(restoredSearchOpen);
    setSearchMode(restoredSearchMode);
    setSearchQuery(restoredSearchQuery);
    setExcludeQuery(restoredExcludeQuery);
    setCaseSensitive(restoredCaseSens);
    setUseRegex(restoredUseRegex);
    setSelectedLevels(restoredSelectedLevels);
    setIncludeStackTraces(restoredKeepStacks);
    setSearchHits([]);
    setActiveHitIdx(0);
    setSearchScanning(false);
    setResultsDrawerOpen(restoredResultsDrawerOpen && restoredSearchMode === 'find');
    setHistoryOpen(false);
    setHistoryCycleIdx(-1);
    pendingHitBatchRef.current = [];
    if (hitFlushTimerRef.current !== null) {
      window.clearTimeout(hitFlushTimerRef.current);
      hitFlushTimerRef.current = null;
    }
    if (searchDebounceRef.current !== null) {
      window.clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    if (historyCommitTimerRef.current !== null) {
      window.clearTimeout(historyCommitTimerRef.current);
      historyCommitTimerRef.current = null;
    }
    setFilterSummary(null);
    setFilteredLines([]);
    setFilterStartIndex(restoredFilterStartIndex);
    setIncludeChips(restoredIncludeChips);
    setExcludeChips(restoredExcludeChips);
    setIncludeMode(restoredIncludeMode);
    setExpandedContexts({});
    setSearchError(null);
    resetTailForDocSwitch(restoredTailEnabled);
    setForceLogMode(restoredForceLogMode);
    setHighlightRules(restoredHighlights);
    setNewHighlightInput('');
    setContextMenu(null);
    setInspectedLine(null);
    setGotoOpen(false);
    setGotoError(null);
    setMinimap(null);
    setFoldAllStacks(restoredFoldAll);
    setCollapsedStackHeads(new Set(restoredCollapsedHeads));
    setExpandedStackHeads(new Set(restoredExpandedHeads));
    setHistogramOpen(restoredHistogramOpen);
    setHistogram(null);
    setHistogramLoading(false);
    setHistogramZoomStack(restoredZoomStack);
    setSelectedTimeRange(restoredTimeRange);
    resetBookmarksForDocSwitch(restoredBookmarksOpenPref);
    setFocusedLine(null);
    setToolsMenuOpen(false);

    async function initDoc() {
      const [rawDocInfo, persistedBookmarks] = await Promise.all([
        engineClient.textGetInfo(tab.doc_id),
        engineClient.docListBookmarks(tab.doc_id).catch(() => [] as DocBookmarkItem[]),
      ]);
      if (cancelled) return;
      initialDetectedEncodingRef.current = rawDocInfo.detected_encoding ?? rawDocInfo.encoding;

      let docInfo = rawDocInfo;
      if (
        restoredEncodingOverride &&
        restoredEncodingOverride.length > 0 &&
        restoredEncodingOverride !== docInfo.encoding
      ) {
        try {
          docInfo = await engineClient.textSetEncoding(tab.doc_id, restoredEncodingOverride);
          if (cancelled) return;
        } catch {
          // Keep detected encoding if saved override is no longer applicable
        }
      }

      const initMetrics = computeVirtualScrollMetrics({
        activeRowCount: docInfo.total_lines,
        viewportHeight,
        lineHeight: Math.round(restoredFontSize * 1.6),
        wrap: restoredWrap,
        overscanRows: OVERSCAN_ROWS,
        maxVirtualPx: MAX_VIRTUAL_PX,
      });
      const targetStart = Math.min(restoredLine, initMetrics.maxStartLine);
      const seq = ++viewportSeqRef.current;
      const initialCount = Math.max(initMetrics.fetchRows, DEFAULT_VISIBLE_ROWS + OVERSCAN_ROWS);
      const resp = await engineClient.textReadViewport(
        tab.doc_id,
        targetStart,
        initialCount,
        0,
        MAX_COLS,
      );
      if (cancelled || seq !== viewportSeqRef.current) return;
      const isIgnoreTab = detectIgnoreFile(
        tab.metadata.mime_or_ext ?? '',
        tab.metadata.title,
      );
      const effectiveMode: TextViewMode = !hasExplicitSavedViewMode
        ? docInfo.is_markdown
          ? 'markdown'
          : isIgnoreTab
            ? 'ignore_rules'
            : restoredMode
        : restoredMode;
      if (effectiveMode === 'markdown' && docInfo.is_markdown) {
        const html = await engineClient.textRenderMarkdown(tab.doc_id).catch(() => '');
        if (cancelled) return;
        setMarkdownHtml(html);
        setViewMode('markdown');
      }
      if (effectiveMode === 'ignore_rules' && isIgnoreTab) {
        setViewMode('ignore_rules');
        if (
          docInfo.file_size <= MAX_IGNORE_VIEW_BYTES &&
          resp.indexing_complete &&
          targetStart === 0 &&
          resp.lines.length >= resp.total_lines &&
          !resp.lines.some((l) => l.truncated)
        ) {
          setIgnoreTooLarge(false);
          setIgnoreLoading(false);
          setIgnoreRawText(resp.lines.map((l) => l.text).join('\n'));
        } else {
          void loadFullIgnoreText(tab.doc_id, docInfo);
        }
      }
      if (
        effectiveMode === 'config_view' ||
        effectiveMode === 'xml_tree' ||
        effectiveMode === 'prose_reader'
      ) {
        if (
          docInfo.file_size <= MAX_RICH_TEXT_BYTES &&
          resp.indexing_complete &&
          targetStart === 0 &&
          resp.lines.length >= resp.total_lines &&
          !resp.lines.some((l) => l.truncated)
        ) {
          setRichTooLarge(false);
          setRichLoading(false);
          setRichRawText(resp.lines.map((l) => l.text).join('\n'));
        } else {
          void loadFullRichText(tab.doc_id, docInfo);
        }
      }
      if (docInfo.is_csv) {
        if (resp.lines[0]?.line_number === 0) {
          setCsvHeaderLine(resp.lines[0].text);
        } else if (docInfo.total_lines > 0) {
          void engineClient
            .textReadLines(tab.doc_id, [0], 0, MAX_COLS)
            .then((head) => {
              if (!cancelled && head[0]?.line_number === 0) {
                setCsvHeaderLine(head[0].text);
              }
            })
            .catch(() => {});
        }
      }
      if (restoredMode === 'json_tree') {
        void loadFullJsonText(tab.doc_id, docInfo);
      }
      hydrateBookmarks(persistedBookmarks, restoredBookmarksOpenPref);
      if (restoredFocusedLineNum !== null) {
        const matched = resp.lines.find((l) => l.line_number === restoredFocusedLineNum);
        setFocusedLine(
          matched ?? {
            line_number: restoredFocusedLineNum,
            byte_offset: 0,
            text: '',
            truncated: false,
            total_line_bytes: 0,
          },
        );
      }
      initializedRef.current = true;
      setStartLine(targetStart);
      setInfo({
        ...docInfo,
        total_lines: resp.total_lines,
        indexing_complete: resp.indexing_complete,
      });
      setLines(resp.lines);

      const hasActiveFilterCriteria = Boolean(
        restoredSearchQuery.trim() ||
          restoredExcludeQuery.trim() ||
          restoredIncludeChips.some((c) => c.enabled && c.term.trim().length > 0) ||
          restoredExcludeChips.some((c) => c.enabled && c.term.trim().length > 0) ||
          restoredSelectedLevels.length > 0 ||
          restoredTimeRange !== null,
      );
      if (restoredSearchMode === 'filter' && hasActiveFilterCriteria) {
        void runSearchOrFilterRef.current({
          mode: 'filter',
          query: restoredSearchQuery,
          exclude: restoredExcludeQuery,
          includeTerms: restoredIncludeChips,
          excludeTerms: restoredExcludeChips,
          combineMode: restoredIncludeMode,
          caseSens: restoredCaseSens,
          regex: restoredUseRegex,
          levels: restoredSelectedLevels,
          keepStacks: restoredKeepStacks,
          timeRange: restoredTimeRange,
          initialFilterStartIndex: restoredFilterStartIndex,
          commitHistoryMode: 'none',
        });
      } else if (
        restoredSearchMode === 'find' &&
        restoredSearchOpen &&
        (restoredSearchQuery.trim().length > 0 ||
          restoredIncludeChips.some((c) => c.enabled && c.term.trim().length > 0))
      ) {
        void runSearchOrFilterRef.current({
          mode: 'find',
          query: restoredSearchQuery,
          exclude: restoredExcludeQuery,
          includeTerms: restoredIncludeChips,
          excludeTerms: restoredExcludeChips,
          combineMode: restoredIncludeMode,
          caseSens: restoredCaseSens,
          regex: restoredUseRegex,
          levels: restoredSelectedLevels,
          commitHistoryMode: 'none',
        });
      }
    }

    void initDoc();
    return () => {
      cancelled = true;
    };
  }, [tab.doc_id]);

  const persistCurrentState = useCallback(async () => {
    if (!initializedRef.current) return;
    const docId = tab.doc_id;
    const snapshot = latestStateRef.current;
    const store = useAppStore.getState();
    const fullViewState: TabViewState = {
      startLine: snapshot.startLine,
      colStart: 0,
      wrap: snapshot.wrap,
      fontSize: snapshot.fontSize,
      viewMode: snapshot.viewMode,
      encodingOverride: snapshot.encodingOverride,
      foldAllStacks: snapshot.foldAllStacks,
      collapsedStackHeads: snapshot.collapsedStackHeads,
      expandedStackHeads: snapshot.expandedStackHeads,
      highlightRules: snapshot.highlightRules,
      searchOpen: snapshot.searchOpen,
      searchMode: snapshot.searchMode,
      searchQuery: snapshot.searchQuery,
      excludeQuery: snapshot.excludeQuery,
      includeChips: snapshot.includeChips,
      excludeChips: snapshot.excludeChips,
      includeMode: snapshot.includeMode,
      selectedLevels: snapshot.selectedLevels,
      includeStackTraces: snapshot.includeStackTraces,
      caseSensitive: snapshot.caseSensitive,
      useRegex: snapshot.useRegex,
      selectedTimeRange: snapshot.selectedTimeRange,
      histogramZoomStack: snapshot.histogramZoomStack,
      histogramOpen: snapshot.histogramOpen,
      bookmarksOpen: snapshot.bookmarksOpen,
      resultsDrawerOpen: snapshot.resultsDrawerOpen,
      filterStartIndex: snapshot.filterStartIndex,
      focusedLineNumber: snapshot.focusedLineNumber,
      tailEnabled: snapshot.tailEnabled,
      forceLogMode: snapshot.forceLogMode,
      mdTocOpen: snapshot.mdTocOpen,
      mdWidthMode: snapshot.mdWidthMode,
    };
    store.setTabViewState(docId, fullViewState);
    const anchor: AnchorCoordinate | null = snapshot.firstLine
      ? {
          kind: 'text_byte_range',
          start_byte: snapshot.firstLine.byte_offset,
          end_byte: snapshot.firstLine.byte_offset,
          line_hint: snapshot.firstLine.line_number,
        }
      : null;
    if (anchor) {
      store.updateTabAnchor(docId, anchor);
    }
    store.updateTabViewState(
      docId,
      fullViewState as unknown as Record<string, unknown>,
      snapshot.fontSize / 14,
    );
    await engineClient.docSaveReadingState(
      docId,
      anchor,
      snapshot.fontSize / 14,
      fullViewState as unknown as Record<string, unknown>,
    );
  }, [tab.doc_id]);

  // Register flusher & persist full view state + anchor when switching tabs or closing
  useEffect(() => {
    const unregister = registerViewerFlusher(tab.doc_id, persistCurrentState);
    return () => {
      unregister();
      void persistCurrentState();
    };
  }, [tab.doc_id, persistCurrentState]);

  // Register unified system-level Viewport Fit actions according to active text view semantics
  useEffect(() => {
    if (viewMode === 'csv_table') return;
    if (viewMode === 'markdown') {
      return registerViewportFitController(tab.doc_id, {
        fitWidth: () => setMdWidthMode('full'),
        fitPage: () => setMdWidthMode('wide'),
        actualSize: () => setMdWidthMode('standard'),
        getActiveMode: () =>
          mdWidthMode === 'full'
            ? 'fit_width'
            : mdWidthMode === 'wide'
              ? 'fit_page'
              : 'actual_size',
      });
    }
    return registerViewportFitController(tab.doc_id, {
      fitWidth: () => setWrap(true),
      actualSize: () => setWrap(false),
      getActiveMode: () => (wrap ? 'fit_width' : 'actual_size'),
    });
  }, [tab.doc_id, viewMode, mdWidthMode, wrap]);

  const flushPendingHitBatch = useCallback(() => {
    if (hitFlushTimerRef.current !== null) {
      window.clearTimeout(hitFlushTimerRef.current);
      hitFlushTimerRef.current = null;
    }
    if (pendingHitBatchRef.current.length === 0) return;
    const chunk = pendingHitBatchRef.current;
    pendingHitBatchRef.current = [];
    setSearchHits((prev) => [...prev, ...chunk]);
  }, []);

  useEffect(() => {
    return () => {
      if (hitFlushTimerRef.current !== null) {
        window.clearTimeout(hitFlushTimerRef.current);
      }
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current);
      }
      if (historyCommitTimerRef.current !== null) {
        window.clearTimeout(historyCommitTimerRef.current);
      }
      if (csvFilterTimerRef.current !== null) {
        window.clearTimeout(csvFilterTimerRef.current);
      }
    };
  }, []);

  // Listen to background sparse index completion and streaming search hits
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void engineClient
      .onEngineEvent((evt) => {
        if (evt.event === 'text_index_completed' && evt.doc_id === tab.doc_id) {
          if (latestStateRef.current.startLine > 0) {
            needsScrollSyncRef.current = true;
          }
          setInfo((prev) =>
            prev ? { ...prev, total_lines: evt.total_lines, indexing_complete: true } : prev,
          );
        } else if (
          evt.event === 'search_hit_batch' &&
          evt.doc_id === tab.doc_id &&
          evt.request_id === activeSearchIdRef.current
        ) {
          pendingHitBatchRef.current.push(...evt.anchors);
          if (hitFlushTimerRef.current === null) {
            hitFlushTimerRef.current = window.setTimeout(() => {
              flushPendingHitBatch();
            }, 50);
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      if (unlisten) unlisten();
    };
  }, [tab.doc_id, flushPendingHitBatch]);

  // Fallback polling while large-file background indexing is running in case completion event raced
  const hasInfo = info !== null;
  const isIndexingComplete = info?.indexing_complete ?? true;
  useEffect(() => {
    if (!hasInfo || isIndexingComplete) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void engineClient.textGetInfo(tab.doc_id).then((next) => {
        if (cancelled) return;
        setInfo((prev) => {
          if (!prev) return prev;
          if (
            prev.total_lines === next.total_lines &&
            prev.indexing_complete === next.indexing_complete
          ) {
            return prev;
          }
          if (latestStateRef.current.startLine > 0) {
            needsScrollSyncRef.current = true;
          }
          return next;
        });
      });
    }, 400);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [tab.doc_id, isIndexingComplete, hasInfo]);

  const scrollByLines = useCallback((deltaLines: number) => {
    if (deltaLines === 0) return;
    const ws = wheelStateRef.current;
    if (ws.activeRowCount <= ws.visibleRows || ws.maxStartLine <= 0) return;
    const nextRow = Math.max(0, Math.min(ws.maxStartLine, ws.activeStartRow + deltaLines));
    if (deltaLines < 0 && ws.tailEnabled) {
      setTailPaused(true);
    }
    if (nextRow === ws.activeStartRow) return;
    ws.activeStartRow = nextRow;
    if (ws.isFilterActive) {
      setFilterStartIndex(nextRow);
    } else {
      setStartLine(nextRow);
    }
    const el = scrollRef.current;
    if (el) {
      const nextTop = (nextRow / ws.maxStartLine) * ws.maxScrollTop;
      el.scrollTop = nextTop;
      const appliedTop = el.scrollTop;
      lastScrollTopRef.current = appliedTop;
      programScrollTargetTopRef.current = appliedTop;
    }
  }, []);

  // Intercept vertical mouse wheel to scroll a predictable fixed number of lines regardless of file compression ratio.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || viewMode === 'markdown') return;
    const onWheel = (e: WheelEvent) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.deltaY === 0 ||
        Math.abs(e.deltaY) <= Math.abs(e.deltaX)
      ) {
        return;
      }
      const ws = wheelStateRef.current;
      if (ws.activeRowCount <= ws.visibleRows || ws.maxStartLine <= 0) {
        return;
      }
      e.preventDefault();

      let deltaLines = 0;
      if (e.deltaMode === 1) {
        deltaLines = Math.trunc(e.deltaY);
      } else if (e.deltaMode === 2) {
        deltaLines = Math.trunc(e.deltaY * ws.visibleRows);
      } else {
        if (wheelPixelAccumRef.current * e.deltaY < 0) {
          wheelPixelAccumRef.current = 0;
        }
        wheelPixelAccumRef.current += e.deltaY;
        const pxPerLine = Math.max(ws.lineHeight, 33);
        deltaLines = Math.trunc(wheelPixelAccumRef.current / pxPerLine);
        wheelPixelAccumRef.current -= deltaLines * pxPerLine;
      }
      scrollByLines(deltaLines);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [viewMode, scrollByLines]);

  // Track container height (including horizontal scrollbar height changes)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const updateHeight = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    updateHeight();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateHeight);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [viewMode]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (
      !el ||
      viewMode === 'markdown' ||
      viewMode === 'json_tree' ||
      viewMode === 'ignore_rules'
    ) {
      return;
    }
    if (el.clientHeight > 0 && el.clientHeight !== viewportHeight) {
      setViewportHeight(el.clientHeight);
    }
  }, [lines, wrap, fontSize, viewMode, viewportHeight]);

  // Reload viewport when startLine, filterStartIndex, or viewMode changes after initial load
  useEffect(() => {
    if (!initializedRef.current || !info || viewMode === 'markdown') return;
    if (isFilterActive) {
      if (skipNextFilterReloadRef.current) {
        skipNextFilterReloadRef.current = false;
        return;
      }
      void loadFilteredViewport(filterStartIndex, 0);
    } else {
      skipNextFilterReloadRef.current = false;
      void loadViewport(startLine, 0);
    }
  }, [startLine, filterStartIndex, viewMode, isFilterActive, loadViewport, loadFilteredViewport]);

  // Debounced full view state + reading anchor save
  useEffect(() => {
    if (!initializedRef.current) return;
    const timer = window.setTimeout(() => {
      void persistCurrentState();
    }, 500);
    return () => window.clearTimeout(timer);
  }, [
    tab.doc_id,
    persistCurrentState,
    lines,
    startLine,
    wrap,
    fontSize,
    viewMode,
    info?.encoding,
    foldAllStacks,
    collapsedStackHeads,
    expandedStackHeads,
    highlightRules,
    searchOpen,
    searchMode,
    searchQuery,
    excludeQuery,
    includeChips,
    excludeChips,
    includeMode,
    selectedLevels,
    includeStackTraces,
    caseSensitive,
    useRegex,
    selectedTimeRange,
    histogramZoomStack,
    histogramOpen,
    bookmarksOpen,
    resultsDrawerOpen,
    filterStartIndex,
    focusedLine,
    tailEnabled,
    forceLogMode,
    mdTocOpen,
    mdWidthMode,
  ]);

  // Keyboard shortcuts: Ctrl+F, Ctrl+G, F2 / Shift+F2 bookmarks, Escape cascade
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
      } else if (e.altKey && e.key.toLowerCase() === 'l' && searchOpen) {
        e.preventDefault();
        altLActionRef.current();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setGotoError(null);
        setGotoOpen((open) => !open);
      } else if (e.key === 'F2') {
        e.preventDefault();
        if (e.shiftKey) {
          handleStepBookmark(e.ctrlKey || e.metaKey ? -1 : 1);
        } else {
          const activeLines = isFilterActive ? filteredLines : lines;
          const visibleFocused =
            focusedLine &&
            activeLines.some((item) => item.line_number === focusedLine.line_number)
              ? focusedLine
              : null;
          const target = visibleFocused ?? activeLines[0] ?? null;
          if (target) {
            handleToggleBookmark(target);
          }
        }
      } else if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null);
        } else if (historyOpen) {
          setHistoryOpen(false);
        } else if (exportOpen) {
          setExportOpen(false);
        } else if (gotoOpen) {
          setGotoOpen(false);
        } else if (inspectedLine) {
          setInspectedLine(null);
        } else if (resultsDrawerOpen) {
          setResultsDrawerOpen(false);
        } else if (searchOpen) {
          closeSearchBarRef.current();
        }
      } else if (viewMode === 'source' && !gotoOpen && !exportOpen && !contextMenu) {
        const targetEl = (e.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
        const tag = targetEl?.tagName;
        const isEditable =
          e.defaultPrevented ||
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          Boolean(targetEl?.isContentEditable);
        if (!isEditable) {
          const ws = wheelStateRef.current;
          const noMod = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
          if (noMod && e.key === 'ArrowDown') {
            e.preventDefault();
            scrollByLines(1);
          } else if (noMod && e.key === 'ArrowUp') {
            e.preventDefault();
            scrollByLines(-1);
          } else if (noMod && e.key === 'PageDown') {
            e.preventDefault();
            scrollByLines(Math.max(1, ws.visibleRows - 2));
          } else if (noMod && e.key === 'PageUp') {
            e.preventDefault();
            scrollByLines(-Math.max(1, ws.visibleRows - 2));
          } else if ((e.ctrlKey || e.metaKey) && e.key === 'Home') {
            e.preventDefault();
            scrollByLines(-ws.activeRowCount);
          } else if ((e.ctrlKey || e.metaKey) && e.key === 'End') {
            e.preventDefault();
            scrollByLines(ws.activeRowCount);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    searchOpen,
    historyOpen,
    resultsDrawerOpen,
    contextMenu,
    exportOpen,
    gotoOpen,
    inspectedLine,
    bookmarks,
    focusedLine,
    isFilterActive,
    filteredLines,
    lines,
    viewMode,
    scrollByLines,
  ]);

  // Dismiss Tools dropdown on outside mousedown or Escape
  useEffect(() => {
    if (!toolsMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && toolsMenuWrapRef.current?.contains(target)) {
        return;
      }
      setToolsMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setToolsMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [toolsMenuOpen]);

  // Dismiss quick context menu on global click or outside mousedown
  useEffect(() => {
    if (!contextMenu) return;
    const onDocClick = () => setContextMenu(null);
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && contextMenuRef.current?.contains(target)) {
        return;
      }
      setContextMenu(null);
    };
    window.addEventListener('click', onDocClick);
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('click', onDocClick);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [contextMenu]);

  // Fetch minimap density ticks on document index/mode updates (skip during active filter to avoid redundant disk scan)
  useEffect(() => {
    if (!info || info.total_lines === 0 || isFilterActive) return;
    let cancelled = false;
    const reqId = ++minimapSeqRef.current;
    void engineClient
      .textGetMinimap(tab.doc_id, 96, reqId)
      .then((res) => {
        if (!cancelled && res.buckets.length > 0) {
          setMinimap(res);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tab.doc_id, info?.total_lines, info?.file_size, info?.indexing_complete, isFilterActive]);

  // Poll progressive background filter scan and pull first screen if Stage 1 had sparse matches
  useEffect(() => {
    if (!isFilterScanning) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void engineClient
        .textFilterStatus(tab.doc_id)
        .then((next) => {
          if (cancelled || !next.active) return;
          setFilterSummary(next);
          const { filteredLinesLen, filterStartIndex: curStart } =
            latestFilteredStateRef.current;
          if (
            filteredLinesLen < visibleRowsRef.current + OVERSCAN_ROWS &&
            next.matched_lines > curStart + filteredLinesLen
          ) {
            void loadFilteredViewport(curStart, 0);
          }
        })
        .catch(() => {});
    }, 150);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isFilterScanning, tab.doc_id, loadFilteredViewport]);

  const activeHistogramZoom =
    histogramZoomStack.length > 0 ? histogramZoomStack[histogramZoomStack.length - 1] : null;
  const hasNonTimeFilterCriteria =
    isFilterActive &&
    Boolean(
      searchQuery.trim() ||
        excludeQuery.trim() ||
        includeChips.some((c) => c.enabled && c.term.trim().length > 0) ||
        excludeChips.some((c) => c.enabled && c.term.trim().length > 0) ||
        selectedLevels.length > 0,
    );
  const filterHistogramKey = !hasNonTimeFilterCriteria
    ? 'unfiltered'
    : filterSummary?.scanning
      ? 'pending'
      : JSON.stringify({
          q: searchQuery,
          ex: excludeQuery,
          ic: includeChips.filter((c) => c.enabled).map((c) => c.term),
          ec: excludeChips.filter((c) => c.enabled).map((c) => c.term),
          m: includeMode,
          lv: selectedLevels,
          cs: caseSensitive,
          re: useRegex,
        });

  // Lazy-fetch exact & filter-linked time distribution histogram when panel is opened
  useEffect(() => {
    if (!histogramOpen || !info || info.total_lines === 0) return;
    if (filterHistogramKey === 'pending') return;
    let cancelled = false;
    const reqId = ++histogramSeqRef.current;
    setHistogramLoading(true);
    const hasCustomOpts = Boolean(activeHistogramZoom) || hasNonTimeFilterCriteria;
    const fetchPromise = hasCustomOpts
      ? engineClient.textGetTimeHistogram(tab.doc_id, 48, reqId, {
          ...(activeHistogramZoom
            ? {
                startTsMs: activeHistogramZoom.startMs,
                endTsMs: activeHistogramZoom.endMs,
              }
            : {}),
          ...(hasNonTimeFilterCriteria ? { useActiveFilter: true } : {}),
        })
      : engineClient.textGetTimeHistogram(tab.doc_id, 48, reqId);
    void fetchPromise
      .then((res) => {
        if (!cancelled) {
          setHistogram(res);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setHistogramLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    histogramOpen,
    tab.doc_id,
    info?.total_lines,
    info?.file_size,
    filterHistogramKey,
    activeHistogramZoom?.startMs,
    activeHistogramZoom?.endMs,
  ]);

  const jumpToLine = useCallback(
    (lineNum: number) => {
      const effectiveTotal =
        info && !info.indexing_complete ? Math.max(totalLines, lineNum + 1) : totalLines;
      const targetMetrics = computeVirtualScrollMetrics({
        activeRowCount: effectiveTotal,
        viewportHeight,
        lineHeight,
        wrap,
        overscanRows: OVERSCAN_ROWS,
        maxVirtualPx: MAX_VIRTUAL_PX,
      });
      const targetMax = targetMetrics.maxStartLine;
      const targetMaxScroll = targetMetrics.maxScrollTop;
      const clamped =
        info && !info.indexing_complete
          ? Math.max(0, lineNum)
          : Math.max(0, Math.min(lineNum, Math.max(0, totalLines - 1)));
      setStartLine(clamped);
      const el = scrollRef.current;
      if (el && targetMax > 0) {
        const nextTop = (Math.min(clamped, targetMax) / targetMax) * targetMaxScroll;
        el.scrollTop = nextTop;
        const appliedTop = el.scrollTop;
        lastScrollTopRef.current = appliedTop;
        programScrollTargetTopRef.current = appliedTop;
      }
    },
    [info, totalLines, lineHeight, viewportHeight, wrap],
  );

  const scrollToTailEnd = useCallback(
    (rowCount: number) => {
      const targetMetrics = computeVirtualScrollMetrics({
        activeRowCount: rowCount,
        viewportHeight,
        lineHeight,
        wrap,
        overscanRows: OVERSCAN_ROWS,
        maxVirtualPx: MAX_VIRTUAL_PX,
      });
      const targetMax = targetMetrics.maxStartLine;
      const targetMaxScroll = targetMetrics.maxScrollTop;
      if (isFilterActive) {
        setFilterStartIndex(targetMax);
      } else {
        setStartLine(targetMax);
      }
      const el = scrollRef.current;
      if (el) {
        const nextTop = targetMax > 0 ? targetMaxScroll : 0;
        el.scrollTop = nextTop;
        const appliedTop = el.scrollTop;
        lastScrollTopRef.current = appliedTop;
        programScrollTargetTopRef.current = appliedTop;
      }
    },
    [isFilterActive, lineHeight, viewportHeight, wrap],
  );

  function handleScroll() {
    if (!initializedRef.current || !info || needsScrollSyncRef.current) return;
    const el = scrollRef.current;
    if (
      el &&
      programScrollTargetTopRef.current !== null &&
      Math.abs(el.scrollTop - programScrollTargetTopRef.current) <= 2
    ) {
      programScrollTargetTopRef.current = null;
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    programScrollTargetTopRef.current = null;
    if (!el || activeRowCount <= visibleRows) {
      if (isFilterActive) setFilterStartIndex(0);
      else setStartLine(0);
      return;
    }
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    const ratio = Math.min(1, Math.max(0, el.scrollTop / maxScrollTop));
    const nextRow = Math.round(ratio * maxStartLine);
    if (tailEnabled && (el.scrollTop < prevTop || nextRow + 1 < maxStartLine)) {
      setTailPaused(true);
    }
    if (isFilterActive) {
      if (nextRow !== filterStartIndex) setFilterStartIndex(nextRow);
    } else if (nextRow !== startLine) {
      setStartLine(nextRow);
    }
  }

  async function handleEncodingChange(nextEnc: string) {
    const docId = tab.doc_id;
    const updated = await engineClient.textSetEncoding(docId, nextEnc);
    setInfo(updated);
    setDrawerCacheEpoch((e) => e + 1);
    setJsonRawText(null);
    setIgnoreRawText(null);
    setRichRawText(null);
    if (bookmarksRef.current.length > 0) {
      void engineClient
        .docListBookmarks(docId)
        .then((refreshed) => {
          if (activeDocIdRef.current !== docId) return;
          hydrateBookmarks(refreshed, undefined, true);
        })
        .catch(() => {});
    }
    if (viewMode === 'markdown' && updated.is_markdown) {
      const html = await engineClient.textRenderMarkdown(docId);
      setMarkdownHtml(html);
      return;
    }
    if (viewMode === 'json_tree') {
      await loadFullJsonText(docId, updated);
      return;
    }
    if (viewMode === 'ignore_rules') {
      await loadFullIgnoreText(docId, updated);
      return;
    }
    if (
      viewMode === 'config_view' ||
      viewMode === 'xml_tree' ||
      viewMode === 'prose_reader'
    ) {
      await loadFullRichText(docId, updated);
      return;
    }
    if (codeOutlineOpen) {
      void loadFullRichText(docId, updated);
    }
    if (updated.is_csv && updated.total_lines > 0) {
      void engineClient
        .textReadLines(docId, [0], 0, MAX_COLS)
        .then((head) => {
          if (activeDocIdRef.current === docId && head[0]?.line_number === 0) {
            setCsvHeaderLine(head[0].text);
          }
        })
        .catch(() => {});
    }
    if (isFilterActive) {
      await loadFilteredViewport(filterStartIndex, 0);
    } else {
      await loadViewport(startLine, 0);
    }
  }

  async function loadFullJsonText(docId: number, docInfo: TextDocumentInfo | null) {
    if (!docInfo) return;
    if (docInfo.file_size > MAX_JSON_TREE_BYTES) {
      setJsonTooLarge(true);
      setJsonRawText(null);
      setJsonLoading(false);
      return;
    }
    setJsonTooLarge(false);
    setJsonLoading(true);
    try {
      const result = await loadFullDocumentText(docId, docInfo.total_lines, {
        maxLines: MAX_JSON_TREE_LINES,
        maxLineBytes: MAX_JSON_TREE_BYTES,
        maxCols: MAX_COLS,
        isStale: () => activeDocIdRef.current !== docId,
      });
      if (result.status === 'too_large') {
        // Hand over to the engine-backed lazy tree instead of parsing a partial document.
        setJsonTooLarge(true);
        setJsonRawText(null);
        return;
      }
      setJsonRawText(result.text);
    } catch (err) {
      if (err instanceof FullTextStaleError) return;
      if (activeDocIdRef.current === docId) {
        setJsonRawText(null);
      }
    } finally {
      if (activeDocIdRef.current === docId) {
        setJsonLoading(false);
      }
    }
  }

  async function handleToggleJsonTree() {
    if (viewMode === 'json_tree') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
      return;
    }
    setViewMode('json_tree');
    await loadFullJsonText(tab.doc_id, info);
  }

  async function loadFullIgnoreText(docId: number, docInfo: TextDocumentInfo | null) {
    if (!docInfo) return;
    if (docInfo.file_size > MAX_IGNORE_VIEW_BYTES) {
      setIgnoreTooLarge(true);
      setIgnoreRawText(null);
      setIgnoreLoading(false);
      return;
    }
    setIgnoreTooLarge(false);
    setIgnoreLoading(true);
    try {
      const result = await loadFullDocumentText(docId, docInfo.total_lines, {
        maxLines: MAX_IGNORE_VIEW_LINES,
        maxLineBytes: MAX_IGNORE_VIEW_BYTES,
        maxCols: MAX_COLS,
        isStale: () => activeDocIdRef.current !== docId,
      });
      if (result.status === 'too_large') {
        setIgnoreTooLarge(true);
        setIgnoreRawText(null);
        return;
      }
      setIgnoreRawText(result.text);
    } catch (err) {
      if (err instanceof FullTextStaleError) return;
      if (activeDocIdRef.current === docId) {
        setIgnoreRawText(null);
      }
    } finally {
      if (activeDocIdRef.current === docId) {
        setIgnoreLoading(false);
      }
    }
  }

  async function handleToggleIgnoreRules() {
    if (viewMode === 'ignore_rules') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
      return;
    }
    setViewMode('ignore_rules');
    await loadFullIgnoreText(tab.doc_id, info);
  }

  async function loadFullRichText(docId: number, docInfo: TextDocumentInfo | null) {
    if (!docInfo) return;
    if (docInfo.file_size > MAX_RICH_TEXT_BYTES) {
      setRichTooLarge(true);
      setRichRawText(null);
      setRichLoading(false);
      return;
    }
    setRichTooLarge(false);
    setRichLoading(true);
    try {
      const result = await loadFullDocumentText(docId, docInfo.total_lines, {
        maxLines: MAX_RICH_TEXT_LINES,
        maxLineBytes: MAX_RICH_TEXT_BYTES,
        maxCols: MAX_COLS,
        isStale: () => activeDocIdRef.current !== docId,
      });
      if (result.status === 'too_large') {
        setRichTooLarge(true);
        setRichRawText(null);
        return;
      }
      setRichRawText(result.text);
    } catch (err) {
      if (err instanceof FullTextStaleError) return;
      if (activeDocIdRef.current === docId) {
        setRichRawText(null);
      }
    } finally {
      if (activeDocIdRef.current === docId) {
        setRichLoading(false);
      }
    }
  }

  async function ensureRichTextLoaded() {
    if (richRawText !== null || richTooLarge) return;
    if (
      info &&
      info.file_size <= MAX_RICH_TEXT_BYTES &&
      info.indexing_complete &&
      startLine === 0 &&
      lines.length >= info.total_lines &&
      !lines.some((l) => l.truncated)
    ) {
      setRichTooLarge(false);
      setRichLoading(false);
      setRichRawText(lines.map((l) => l.text).join('\n'));
      return;
    }
    await loadFullRichText(tab.doc_id, info);
  }

  async function handleToggleRichMode(target: 'config_view' | 'xml_tree' | 'prose_reader') {
    if (viewMode === target) {
      needsScrollSyncRef.current = true;
      setViewMode('source');
      return;
    }
    setViewMode(target);
    await ensureRichTextLoaded();
  }

  async function handleToggleCodeOutline() {
    if (codeOutlineOpen) {
      setCodeOutlineOpen(false);
      return;
    }
    setCodeOutlineOpen(true);
    await ensureRichTextLoaded();
  }

  async function handleToggleMarkdown() {
    if (viewMode === 'markdown') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
      return;
    }
    const html = await engineClient.textRenderMarkdown(tab.doc_id);
    setMarkdownHtml(html);
    setViewMode('markdown');
  }

  const cancelPendingSearchTimers = useCallback(() => {
    if (searchDebounceRef.current !== null) {
      window.clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    if (historyCommitTimerRef.current !== null) {
      window.clearTimeout(historyCommitTimerRef.current);
      historyCommitTimerRef.current = null;
    }
  }, []);

  const commitHistoryEntry = useCallback(
    (
      entry: {
        mode: 'find' | 'filter';
        query: string;
        exclude: string;
        includeTerms?: FilterTermChip[];
        excludeTerms?: FilterTermChip[];
        combineMode?: FilterCombineMode;
        caseSens: boolean;
        regex: boolean;
        levels: string[];
      },
      forcePinned?: boolean,
    ) => {
      const incTerms = (entry.includeTerms ?? [])
        .filter((c) => c.enabled && c.term.trim().length > 0)
        .map((c) => c.term.trim());
      const excTerms = (entry.excludeTerms ?? [])
        .filter((c) => c.enabled && c.term.trim().length > 0)
        .map((c) => c.term.trim());
      setSearchHistory((prev) => {
        const next = recordSearchHistory(prev, {
          query: entry.query,
          exclude: entry.exclude,
          ...(incTerms.length > 0 ? { includeTerms: incTerms } : {}),
          ...(excTerms.length > 0 ? { excludeTerms: excTerms } : {}),
          ...(entry.combineMode === 'any' ? { includeMode: 'any' } : {}),
          mode: entry.mode,
          caseSensitive: entry.caseSens,
          useRegex: entry.regex,
          levels: entry.levels,
          ...(forcePinned !== undefined ? { forcePinned } : {}),
        });
        saveSearchHistory(next);
        return next;
      });
    },
    [],
  );

  const scheduleHistoryCommit = useCallback(
    (entry: {
      mode: 'find' | 'filter';
      query: string;
      exclude: string;
      includeTerms?: FilterTermChip[];
      excludeTerms?: FilterTermChip[];
      combineMode?: FilterCombineMode;
      caseSens: boolean;
      regex: boolean;
      levels: string[];
    }) => {
      if (historyCommitTimerRef.current !== null) {
        window.clearTimeout(historyCommitTimerRef.current);
        historyCommitTimerRef.current = null;
      }
      const hasChips =
        (entry.includeTerms ?? []).some((c) => c.enabled && c.term.trim().length > 0) ||
        (entry.excludeTerms ?? []).some((c) => c.enabled && c.term.trim().length > 0);
      if (!entry.query.trim() && !entry.exclude.trim() && entry.levels.length === 0 && !hasChips) {
        return;
      }
      historyCommitTimerRef.current = window.setTimeout(() => {
        historyCommitTimerRef.current = null;
        commitHistoryEntry(entry);
      }, 1200);
    },
    [commitHistoryEntry],
  );

  const resetBackendFilterIfActive = useCallback(
    (wasActive: boolean) => {
      if (activeFilterIdRef.current > 0) {
        void engineClient.requestCancel(activeFilterIdRef.current);
      }
      const nextFilterId = activeFilterIdRef.current + 1;
      activeFilterIdRef.current = nextFilterId;
      if (wasActive) {
        void engineClient
          .textFilterApply(
            tab.doc_id,
            {
              include: '',
              exclude: '',
              case_sensitive: false,
              use_regex: false,
              levels: [],
            },
            nextFilterId,
          )
          .catch(() => {});
      }
    },
    [tab.doc_id],
  );

  const clearFilterViewState = useCallback(() => {
    resetBackendFilterIfActive(Boolean(filterSummary?.active));
    setFilterSummary(null);
    setFilteredLines([]);
    setExpandedContexts({});
    needsScrollSyncRef.current = true;
  }, [filterSummary?.active, resetBackendFilterIfActive]);

  const handleClearAllFilters = useCallback(() => {
    cancelPendingSearchTimers();
    if (activeSearchIdRef.current > 0) {
      void engineClient.requestCancel(activeSearchIdRef.current);
      activeSearchIdRef.current += 1;
    }
    pendingHitBatchRef.current = [];
    if (hitFlushTimerRef.current !== null) {
      window.clearTimeout(hitFlushTimerRef.current);
      hitFlushTimerRef.current = null;
    }
    if (csvFilterTimerRef.current !== null) {
      window.clearTimeout(csvFilterTimerRef.current);
      csvFilterTimerRef.current = null;
    }
    setCsvFilterQuery('');
    setCsvFilterPending(false);
    resetBackendFilterIfActive(Boolean(filterSummary?.active));
    setSearchScanning(false);
    setSearchHits([]);
    setActiveHitIdx(0);
    setSearchQuery('');
    setExcludeQuery('');
    setIncludeChips([]);
    setExcludeChips([]);
    setIncludeMode('all');
    setSelectedLevels([]);
    setSelectedTimeRange(null);
    setHistogramZoomStack([]);
    setFilterSummary(null);
    setFilteredLines([]);
    setExpandedContexts({});
    setSearchError(null);
    setHistoryCycleIdx(-1);
    needsScrollSyncRef.current = true;
  }, [cancelPendingSearchTimers, filterSummary?.active, resetBackendFilterIfActive]);

  const closeSearchBarAndReset = useCallback(() => {
    handleClearAllFilters();
    setSearchOpen(false);
    setHistoryOpen(false);
    setResultsDrawerOpen(false);
    setSearchMode('find');
  }, [handleClearAllFilters]);
  closeSearchBarRef.current = closeSearchBarAndReset;
  altLActionRef.current = () => {
    const wasFilter = searchMode === 'filter' || isFilterActive;
    if (wasFilter) {
      cancelPendingSearchTimers();
      clearFilterViewState();
      setSearchMode('find');
      setResultsDrawerOpen(true);
      void runSearchOrFilter({
        mode: 'find',
        query: searchQuery,
        exclude: excludeQuery,
        caseSens: caseSensitive,
        regex: useRegex,
        levels: selectedLevels,
      });
    } else {
      setResultsDrawerOpen((open) => !open);
    }
  };

  const runSearchOrFilter = useCallback(
    async (opts: {
      mode: 'find' | 'filter';
      query: string;
      exclude: string;
      includeTerms?: FilterTermChip[];
      excludeTerms?: FilterTermChip[];
      combineMode?: FilterCombineMode;
      caseSens: boolean;
      regex: boolean;
      levels: string[];
      keepStacks?: boolean;
      timeRange?: { startMs: number; endMs: number } | null;
      initialFilterStartIndex?: number;
      commitHistoryMode?: 'none' | 'dwell' | 'immediate';
    }) => {
      setSearchError(null);
      if (opts.mode === 'find') {
        if (activeSearchIdRef.current > 0) {
          await engineClient.requestCancel(activeSearchIdRef.current);
        }
        const nextId = activeSearchIdRef.current + 1;
        activeSearchIdRef.current = nextId;
        pendingHitBatchRef.current = [];
        if (hitFlushTimerRef.current !== null) {
          window.clearTimeout(hitFlushTimerRef.current);
          hitFlushTimerRef.current = null;
        }
        setSearchHits([]);
        setActiveHitIdx(0);
        const activeIncludeTerms = (opts.includeTerms ?? includeChips)
          .filter((c) => c.enabled && c.term.trim().length > 0)
          .map((c) => c.term.trim());
        const activeExcludeTerms = (opts.excludeTerms ?? excludeChips)
          .filter((c) => c.enabled && c.term.trim().length > 0)
          .map((c) => c.term.trim());
        const effectiveCombineMode = opts.combineMode ?? includeMode;
        if (!opts.query.trim() && activeIncludeTerms.length === 0) {
          setSearchScanning(false);
          return;
        }
        setSearchScanning(true);
        try {
          const hasMultiOptions =
            activeIncludeTerms.length > 0 ||
            activeExcludeTerms.length > 0 ||
            effectiveCombineMode === 'any';
          if (hasMultiOptions) {
            await engineClient.textSearch(
              tab.doc_id,
              opts.query,
              opts.caseSens,
              nextId,
              opts.regex,
              opts.exclude,
              {
                includeTerms: activeIncludeTerms,
                excludeTerms: activeExcludeTerms,
                includeMode: effectiveCombineMode,
              },
            );
          } else {
            await engineClient.textSearch(
              tab.doc_id,
              opts.query,
              opts.caseSens,
              nextId,
              opts.regex,
              opts.exclude,
            );
          }
          if (nextId === activeSearchIdRef.current) {
            flushPendingHitBatch();
            setSearchScanning(false);
            if (opts.commitHistoryMode === 'immediate') {
              commitHistoryEntry(opts);
            } else if (opts.commitHistoryMode === 'dwell') {
              scheduleHistoryCommit(opts);
            }
          }
        } catch {
          if (nextId === activeSearchIdRef.current) {
            flushPendingHitBatch();
            setSearchScanning(false);
            setSearchError(t('text_viewer.invalid_regex'));
          }
        }
        return;
      }

      // Filter mode: bump activeSearchIdRef so stale in-flight find errors cannot overwrite filter state.
      if (csvFilterTimerRef.current !== null) {
        window.clearTimeout(csvFilterTimerRef.current);
        csvFilterTimerRef.current = null;
      }
      setCsvFilterQuery('');
      setCsvFilterPending(false);
      if (activeSearchIdRef.current > 0) {
        await engineClient.requestCancel(activeSearchIdRef.current);
      }
      activeSearchIdRef.current += 1;
      setSearchScanning(false);
      if (activeFilterIdRef.current > 0) {
        await engineClient.requestCancel(activeFilterIdRef.current);
      }
      const nextFilterId = activeFilterIdRef.current + 1;
      activeFilterIdRef.current = nextFilterId;
      setExpandedContexts({});
      const effectiveRange =
        opts.timeRange !== undefined ? opts.timeRange : selectedTimeRange;
      const effectiveKeepStacks = opts.keepStacks ?? includeStackTraces;
      const activeIncludeTerms = (opts.includeTerms ?? includeChips)
        .filter((c) => c.enabled && c.term.trim().length > 0)
        .map((c) => c.term.trim());
      const activeExcludeTerms = (opts.excludeTerms ?? excludeChips)
        .filter((c) => c.enabled && c.term.trim().length > 0)
        .map((c) => c.term.trim());
      const effectiveCombineMode = opts.combineMode ?? includeMode;
      const filterPayload: TextFilterQuery = {
        include: opts.query,
        exclude: opts.exclude,
        ...(activeIncludeTerms.length > 0 ? { include_terms: activeIncludeTerms } : {}),
        ...(activeExcludeTerms.length > 0 ? { exclude_terms: activeExcludeTerms } : {}),
        ...(effectiveCombineMode === 'any' ? { include_mode: 'any' } : {}),
        case_sensitive: opts.caseSens,
        use_regex: opts.regex,
        levels: opts.levels,
        ...(!effectiveKeepStacks ? { include_stack_traces: false } : {}),
        ...(effectiveRange
          ? {
              start_ts_ms: effectiveRange.startMs,
              end_ts_ms: effectiveRange.endMs,
            }
          : {}),
      };
      try {
        const summary = await engineClient.textFilterApply(
          tab.doc_id,
          filterPayload,
          nextFilterId,
        );
        if (nextFilterId !== activeFilterIdRef.current) return;
        const requestedStart = Math.max(0, opts.initialFilterStartIndex ?? 0);
        const targetFilterStart =
          summary.matched_lines > 0
            ? Math.min(requestedStart, Math.max(0, summary.matched_lines - 1))
            : 0;
        skipNextFilterReloadRef.current =
          summary.active &&
          (!wheelStateRef.current.isFilterActive ||
            wheelStateRef.current.activeStartRow !== targetFilterStart);
        setFilterSummary(summary);
        setFilterStartIndex(targetFilterStart);
        needsScrollSyncRef.current = true;
        if (summary.active) {
          const vp = await engineClient.textReadFilteredViewport(
            tab.doc_id,
            targetFilterStart,
            visibleRowsRef.current + OVERSCAN_ROWS,
            0,
            MAX_COLS,
          );
          if (nextFilterId !== activeFilterIdRef.current) return;
          setFilteredLines(vp.lines);
          if (opts.commitHistoryMode === 'immediate') {
            commitHistoryEntry(opts);
          } else if (opts.commitHistoryMode === 'dwell') {
            scheduleHistoryCommit(opts);
          }
        } else {
          setFilteredLines([]);
        }
      } catch {
        setSearchError(t('text_viewer.invalid_regex'));
      }
    },
    [
      tab.doc_id,
      t,
      selectedTimeRange,
      includeStackTraces,
      includeChips,
      excludeChips,
      includeMode,
      flushPendingHitBatch,
      commitHistoryEntry,
      scheduleHistoryCommit,
    ],
  );
  const runSearchOrFilterRef = useRef(runSearchOrFilter);
  runSearchOrFilterRef.current = runSearchOrFilter;

  const handleCsvFilterChange = useCallback(
    (rawQuery: string) => {
      if (csvFilterTimerRef.current !== null) {
        window.clearTimeout(csvFilterTimerRef.current);
        csvFilterTimerRef.current = null;
      }
      setCsvFilterQuery(rawQuery);
      const trimmed = rawQuery.trim();
      if (!trimmed) {
        setCsvFilterPending(false);
        if (searchMode === 'filter') {
          void runSearchOrFilterRef.current({
            mode: 'filter',
            query: searchQuery,
            exclude: excludeQuery,
            caseSens: caseSensitive,
            regex: useRegex,
            levels: selectedLevels,
            commitHistoryMode: 'none',
          });
        } else {
          clearFilterViewState();
        }
        return;
      }
      setCsvFilterPending(true);
      const docId = tab.doc_id;
      csvFilterTimerRef.current = window.setTimeout(() => {
        csvFilterTimerRef.current = null;
        void (async () => {
          if (activeDocIdRef.current !== docId) return;
          if (activeFilterIdRef.current > 0) {
            await engineClient.requestCancel(activeFilterIdRef.current);
          }
          const nextFilterId = activeFilterIdRef.current + 1;
          activeFilterIdRef.current = nextFilterId;
          try {
            const summary = await engineClient.textFilterApply(
              docId,
              {
                include: trimmed,
                exclude: '',
                case_sensitive: false,
                use_regex: false,
                levels: [],
                include_stack_traces: false,
              },
              nextFilterId,
            );
            if (nextFilterId !== activeFilterIdRef.current || activeDocIdRef.current !== docId) {
              return;
            }
            skipNextFilterReloadRef.current =
              summary.active &&
              (!wheelStateRef.current.isFilterActive ||
                wheelStateRef.current.activeStartRow !== 0);
            setFilterSummary(summary);
            setFilterStartIndex(0);
            needsScrollSyncRef.current = true;
            if (summary.active) {
              const vp = await engineClient.textReadFilteredViewport(
                docId,
                0,
                visibleRowsRef.current + OVERSCAN_ROWS,
                0,
                MAX_COLS,
              );
              if (
                nextFilterId !== activeFilterIdRef.current ||
                activeDocIdRef.current !== docId
              ) {
                return;
              }
              setFilteredLines(vp.lines);
            } else {
              setFilteredLines([]);
            }
          } finally {
            if (nextFilterId === activeFilterIdRef.current && activeDocIdRef.current === docId) {
              setCsvFilterPending(false);
            }
          }
        })();
      }, 100);
    },
    [
      clearFilterViewState,
      searchMode,
      searchQuery,
      excludeQuery,
      caseSensitive,
      useRegex,
      selectedLevels,
      tab.doc_id,
    ],
  );

  function scheduleDebouncedSearch(opts: {
    mode: 'find' | 'filter';
    query: string;
    exclude: string;
    caseSens: boolean;
    regex: boolean;
    levels: string[];
  }) {
    cancelPendingSearchTimers();
    searchDebounceRef.current = window.setTimeout(() => {
      searchDebounceRef.current = null;
      void runSearchOrFilter({
        ...opts,
        commitHistoryMode: 'dwell',
      });
    }, 180);
  }

  function handleApplyPreset(preset: SearchPreset) {
    cancelPendingSearchTimers();
    setSearchOpen(true);
    setSearchMode('filter');
    setSearchQuery(preset.query);
    setExcludeQuery(preset.exclude);
    setIncludeChips([]);
    setExcludeChips([]);
    setIncludeMode('all');
    setCaseSensitive(preset.caseSensitive);
    setUseRegex(preset.useRegex);
    setSelectedLevels(preset.levels);
    setHistoryOpen(false);
    setHistoryCycleIdx(-1);
    if (viewMode !== 'source') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
    }
    void runSearchOrFilter({
      mode: 'filter',
      query: preset.query,
      exclude: preset.exclude,
      includeTerms: [],
      excludeTerms: [],
      combineMode: 'all',
      caseSens: preset.caseSensitive,
      regex: preset.useRegex,
      levels: preset.levels,
      commitHistoryMode: 'immediate',
    });
  }

  function handleApplyHistoryItem(item: SearchHistoryItem) {
    cancelPendingSearchTimers();
    const restoredInc = upsertChipList([], item.includeTerms ?? []);
    const restoredExc = upsertChipList([], item.excludeTerms ?? []);
    const restoredCombine: FilterCombineMode = item.includeMode === 'any' ? 'any' : 'all';
    setSearchOpen(true);
    setSearchMode(item.mode);
    setSearchQuery(item.query);
    setExcludeQuery(item.exclude);
    setIncludeChips(restoredInc);
    setExcludeChips(restoredExc);
    setIncludeMode(restoredCombine);
    setCaseSensitive(item.caseSensitive);
    setUseRegex(item.useRegex);
    setSelectedLevels(item.levels);
    setHistoryOpen(false);
    if (item.mode === 'filter' && viewMode !== 'source') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
    }
    void runSearchOrFilter({
      mode: item.mode,
      query: item.query,
      exclude: item.exclude,
      includeTerms: restoredInc,
      excludeTerms: restoredExc,
      combineMode: restoredCombine,
      caseSens: item.caseSensitive,
      regex: item.useRegex,
      levels: item.levels,
      commitHistoryMode: 'immediate',
    });
  }

  function handleCycleHistory(delta: number) {
    if (searchHistory.length === 0) return;
    const nextIdx =
      historyCycleIdx < 0
        ? delta > 0
          ? 0
          : searchHistory.length - 1
        : (historyCycleIdx + delta + searchHistory.length) % searchHistory.length;
    setHistoryCycleIdx(nextIdx);
    const chosen = searchHistory[nextIdx];
    const restoredInc = upsertChipList([], chosen.includeTerms ?? []);
    const restoredExc = upsertChipList([], chosen.excludeTerms ?? []);
    const restoredCombine: FilterCombineMode = chosen.includeMode === 'any' ? 'any' : 'all';
    cancelPendingSearchTimers();
    setSearchMode(chosen.mode);
    setSearchQuery(chosen.query);
    setExcludeQuery(chosen.exclude);
    setIncludeChips(restoredInc);
    setExcludeChips(restoredExc);
    setIncludeMode(restoredCombine);
    setCaseSensitive(chosen.caseSensitive);
    setUseRegex(chosen.useRegex);
    setSelectedLevels(chosen.levels);
    if (chosen.mode === 'filter' && viewMode !== 'source') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
    }
    void runSearchOrFilter({
      mode: chosen.mode,
      query: chosen.query,
      exclude: chosen.exclude,
      includeTerms: restoredInc,
      excludeTerms: restoredExc,
      combineMode: restoredCombine,
      caseSens: chosen.caseSensitive,
      regex: chosen.useRegex,
      levels: chosen.levels,
      commitHistoryMode: 'none',
    });
  }

  function jumpAndRevealSearchLine(lineNum: number) {
    if (viewMode !== 'source') {
      needsScrollSyncRef.current = true;
    }
    setViewMode('source');
    pendingRevealRef.current = { lineNumber: lineNum };
    setFocusedLine({
      line_number: lineNum,
      byte_offset: 0,
      text: '',
      truncated: false,
      total_line_bytes: 0,
    });
    jumpToLine(lineNum);
  }

  function stepSearchHit(delta: number) {
    if (viewMode === 'markdown' && searchMode === 'find') {
      if (mdReaderHitCount === 0) return;
      setMdReaderHitIdx((prev) => (prev + delta + mdReaderHitCount) % mdReaderHitCount);
      return;
    }
    if (searchHits.length === 0) return;
    const nextIdx = (activeHitIdx + delta + searchHits.length) % searchHits.length;
    setActiveHitIdx(nextIdx);
    const hit = searchHits[nextIdx];
    if (hit.kind === 'text_byte_range' && hit.line_hint != null) {
      jumpAndRevealSearchLine(hit.line_hint);
    }
  }

  function handleToggleLevel(levelKey: string) {
    cancelPendingSearchTimers();
    const nextLevels = selectedLevels.includes(levelKey)
      ? selectedLevels.filter((l) => l !== levelKey)
      : [...selectedLevels, levelKey];
    setSelectedLevels(nextLevels);
    const nextMode: 'find' | 'filter' = 'filter';
    setSearchMode(nextMode);
    if (viewMode !== 'source') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
    }
    void runSearchOrFilter({
      mode: nextMode,
      query: searchQuery,
      exclude: excludeQuery,
      caseSens: caseSensitive,
      regex: useRegex,
      levels: nextLevels,
    });
  }

  function handleToggleIncludeStacks() {
    cancelPendingSearchTimers();
    const next = !includeStackTraces;
    setIncludeStackTraces(next);
    if (searchMode === 'filter') {
      void runSearchOrFilter({
        mode: 'filter',
        query: searchQuery,
        exclude: excludeQuery,
        caseSens: caseSensitive,
        regex: useRegex,
        levels: selectedLevels,
        keepStacks: next,
      });
    }
  }

  async function handleToggleContext(lineNum: number, radius = 5) {
    const existing = expandedContexts[lineNum];
    if (existing && existing.radius === radius) {
      setExpandedContexts((prev) => {
        const next = { ...prev };
        delete next[lineNum];
        return next;
      });
      return;
    }
    const ctxLines = await engineClient.textReadContextLines(
      tab.doc_id,
      lineNum,
      radius,
      radius,
      0,
      MAX_COLS,
    );
    setExpandedContexts((prev) => ({
      ...prev,
      [lineNum]: { radius, lines: ctxLines },
    }));
  }

  function handleJumpFromFilteredToSource(lineNum: number) {
    clearFilterViewState();
    setSearchMode('find');
    setViewMode('source');
    needsScrollSyncRef.current = true;
    jumpToLine(lineNum);
  }

  tailActionsRef.current = {
    scrollToTailEnd,
    loadViewport,
    loadFilteredViewport,
  };
  bookmarkActionsRef.current = {
    clearFilterViewState,
    jumpToLine,
  };

  function handleAddHighlightRule(rawPattern: string) {
    const trimmed = rawPattern.trim();
    if (!trimmed) return;
    setHighlightRules((prev) => {
      if (prev.some((r) => r.pattern === trimmed)) {
        return prev.map((r) => (r.pattern === trimmed ? { ...r, enabled: true } : r));
      }
      if (prev.length >= 5) return prev;
      const used = new Set(prev.map((r) => r.slot));
      const freeSlot = ([0, 1, 2, 3, 4] as HighlightSlot[]).find((s) => !used.has(s)) ?? 0;
      return [
        ...prev,
        {
          id: `${freeSlot}-${Date.now()}`,
          pattern: trimmed,
          slot: freeSlot,
          enabled: true,
          caseSensitive: false,
        },
      ];
    });
  }

  function handleToggleHighlightRule(id: string) {
    setHighlightRules((prev) =>
      prev.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)),
    );
  }

  function handleRemoveHighlightRule(id: string) {
    setHighlightRules((prev) => prev.filter((r) => r.id !== id));
  }

  async function handleJumpHighlightRule(rule: HighlightRule, backward: boolean) {
    if (!rule.pattern) return;
    if (!rule.enabled) {
      setHighlightRules((prev) =>
        prev.map((r) => (r.id === rule.id ? { ...r, enabled: true } : r)),
      );
    }
    const fromLine = focusedLine?.line_number ?? startLine;
    const targetLine = await engineClient.textFindNext(
      tab.doc_id,
      rule.pattern,
      fromLine,
      backward,
      rule.caseSensitive,
    );
    if (targetLine === null) return;
    pendingRevealRef.current = { lineNumber: targetLine, slot: rule.slot };
    clearFilterViewState();
    setSearchMode('find');
    setViewMode('source');
    setFocusedLine({
      line_number: targetLine,
      byte_offset: 0,
      text: rule.pattern,
      truncated: false,
      total_line_bytes: rule.pattern.length,
    });
    jumpToLine(targetLine);
  }

  function upsertChipList(existing: FilterTermChip[], termsToAdd: string[]): FilterTermChip[] {
    let next = existing.map((c) => ({ ...c }));
    for (const raw of termsToAdd) {
      const clean = raw.trim();
      if (!clean) continue;
      const found = next.find((c) => c.term === clean);
      if (found) {
        found.enabled = true;
      } else {
        next.push({
          id: `fc-${filterChipSeqRef.current++}`,
          term: clean,
          enabled: true,
        });
      }
    }
    return next;
  }

  function handleCommitFilterChip(kind: 'include' | 'exclude', rawTerm: string) {
    const clean = rawTerm.trim();
    if (!clean) return;
    cancelPendingSearchTimers();
    if (searchMode === 'filter' && viewMode !== 'source') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
    }
    if (kind === 'include') {
      const nextInclude = upsertChipList(includeChips, [clean]);
      setIncludeChips(nextInclude);
      setSearchQuery('');
      void runSearchOrFilter({
        mode: searchMode,
        query: '',
        exclude: excludeQuery,
        includeTerms: nextInclude,
        caseSens: caseSensitive,
        regex: useRegex,
        levels: selectedLevels,
      });
    } else {
      const nextExclude = upsertChipList(excludeChips, [clean]);
      setExcludeChips(nextExclude);
      setExcludeQuery('');
      void runSearchOrFilter({
        mode: searchMode,
        query: searchQuery,
        exclude: '',
        excludeTerms: nextExclude,
        caseSens: caseSensitive,
        regex: useRegex,
        levels: selectedLevels,
      });
    }
  }

  function handleToggleFilterChip(kind: 'include' | 'exclude', chipId: string) {
    cancelPendingSearchTimers();
    if (kind === 'include') {
      const nextInclude = includeChips.map((c) =>
        c.id === chipId ? { ...c, enabled: !c.enabled } : c,
      );
      setIncludeChips(nextInclude);
      void runSearchOrFilter({
        mode: searchMode,
        query: searchQuery,
        exclude: excludeQuery,
        includeTerms: nextInclude,
        caseSens: caseSensitive,
        regex: useRegex,
        levels: selectedLevels,
      });
    } else {
      const nextExclude = excludeChips.map((c) =>
        c.id === chipId ? { ...c, enabled: !c.enabled } : c,
      );
      setExcludeChips(nextExclude);
      void runSearchOrFilter({
        mode: searchMode,
        query: searchQuery,
        exclude: excludeQuery,
        excludeTerms: nextExclude,
        caseSens: caseSensitive,
        regex: useRegex,
        levels: selectedLevels,
      });
    }
  }

  function handleRemoveFilterChip(kind: 'include' | 'exclude', chipId: string) {
    cancelPendingSearchTimers();
    if (kind === 'include') {
      const nextInclude = includeChips.filter((c) => c.id !== chipId);
      setIncludeChips(nextInclude);
      void runSearchOrFilter({
        mode: searchMode,
        query: searchQuery,
        exclude: excludeQuery,
        includeTerms: nextInclude,
        caseSens: caseSensitive,
        regex: useRegex,
        levels: selectedLevels,
      });
    } else {
      const nextExclude = excludeChips.filter((c) => c.id !== chipId);
      setExcludeChips(nextExclude);
      void runSearchOrFilter({
        mode: searchMode,
        query: searchQuery,
        exclude: excludeQuery,
        excludeTerms: nextExclude,
        caseSens: caseSensitive,
        regex: useRegex,
        levels: selectedLevels,
      });
    }
  }

  function handleToggleIncludeMode() {
    cancelPendingSearchTimers();
    const nextMode: FilterCombineMode = includeMode === 'all' ? 'any' : 'all';
    setIncludeMode(nextMode);
    void runSearchOrFilter({
      mode: searchMode,
      query: searchQuery,
      exclude: excludeQuery,
      combineMode: nextMode,
      caseSens: caseSensitive,
      regex: useRegex,
      levels: selectedLevels,
    });
  }

  function handleFilterAllHighlights() {
    cancelPendingSearchTimers();
    const enabled = highlightRules.filter((r) => r.enabled && r.pattern.trim().length > 0);
    if (enabled.length === 0) return;
    const nextChips = upsertChipList(
      [],
      enabled.map((r) => r.pattern),
    );
    setSearchOpen(true);
    setSearchMode('filter');
    setUseRegex(false);
    setIncludeMode('any');
    setIncludeChips(nextChips);
    setSearchQuery('');
    if (viewMode !== 'source') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
    }
    void runSearchOrFilter({
      mode: 'filter',
      query: '',
      exclude: excludeQuery,
      includeTerms: nextChips,
      combineMode: 'any',
      caseSens: caseSensitive,
      regex: false,
      levels: selectedLevels,
    });
  }

  function handleQuickFilter(kind: 'include' | 'exclude', token: string) {
    cancelPendingSearchTimers();
    const clean = token.trim();
    if (!clean) return;
    setSearchOpen(true);
    setSearchMode('filter');
    const keepExistingLiteralDraft = !useRegex;
    setUseRegex(false);
    if (viewMode !== 'source') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
    }
    if (kind === 'include') {
      const seeds = keepExistingLiteralDraft && searchQuery.trim() ? [searchQuery, clean] : [clean];
      const nextInclude = upsertChipList(includeChips, seeds);
      setIncludeChips(nextInclude);
      setSearchQuery('');
      void runSearchOrFilter({
        mode: 'filter',
        query: '',
        exclude: excludeQuery,
        includeTerms: nextInclude,
        caseSens: caseSensitive,
        regex: false,
        levels: selectedLevels,
      });
    } else {
      const seeds = keepExistingLiteralDraft && excludeQuery.trim() ? [excludeQuery, clean] : [clean];
      const nextExclude = upsertChipList(excludeChips, seeds);
      setExcludeChips(nextExclude);
      setExcludeQuery('');
      void runSearchOrFilter({
        mode: 'filter',
        query: searchQuery,
        exclude: '',
        excludeTerms: nextExclude,
        caseSens: caseSensitive,
        regex: false,
        levels: selectedLevels,
      });
    }
  }

  function handleToggleStackHead(headLine: number, currentlyCollapsed: boolean) {
    if (foldAllStacks) {
      setExpandedStackHeads((prev) => {
        const next = new Set(prev);
        if (currentlyCollapsed) next.add(headLine);
        else next.delete(headLine);
        return next;
      });
    } else {
      setCollapsedStackHeads((prev) => {
        const next = new Set(prev);
        if (currentlyCollapsed) next.delete(headLine);
        else next.add(headLine);
        return next;
      });
    }
  }

  function handleToggleFoldAllStacks() {
    setFoldAllStacks((prev) => !prev);
    setCollapsedStackHeads(new Set());
    setExpandedStackHeads(new Set());
  }

  async function handleGoToSubmit(rawQuery: string) {
    const q = rawQuery.trim();
    if (!q || totalLines === 0) return;
    setGotoError(null);

    const jumpSource = (targetLine: number) => {
      const clamped =
        info && !info.indexing_complete
          ? Math.max(0, targetLine)
          : Math.max(0, Math.min(targetLine, Math.max(0, totalLines - 1)));
      clearFilterViewState();
      setSearchMode('find');
      if (viewMode !== 'source') {
        needsScrollSyncRef.current = true;
      }
      setViewMode('source');
      pendingRevealRef.current = { lineNumber: clamped };
      setFocusedLine({
        line_number: clamped,
        byte_offset: 0,
        text: '',
        truncated: false,
        total_line_bytes: 0,
      });
      jumpToLine(clamped);
      setGotoOpen(false);
    };

    if (/^\d+$/.test(q)) {
      jumpSource(Number(q) - 1);
      return;
    }

    const pctMatch = /^(\d+(?:\.\d+)?)%$/.exec(q);
    if (pctMatch) {
      const pct = Math.max(0, Math.min(100, Number(pctMatch[1])));
      const target = Math.round((pct / 100) * Math.max(0, totalLines - 1));
      jumpSource(target);
      return;
    }

    try {
      const res = await engineClient.textJumpTimestamp(tab.doc_id, q);
      if (res.found) {
        jumpSource(res.line_number);
      } else {
        setGotoError(t('text_viewer.goto_not_found'));
      }
    } catch {
      setGotoError(t('text_viewer.goto_not_found'));
    }
  }

  function handleMinimapJumpRatio(ratio: number) {
    if (totalLines <= 0) return;
    const targetLine = Math.round(ratio * Math.max(0, totalLines - 1));
    clearFilterViewState();
    setSearchMode('find');
    if (viewMode !== 'source') {
      needsScrollSyncRef.current = true;
    }
    setViewMode('source');
    jumpToLine(targetLine);
  }

  function applyHistogramTimeRange(nextRange: { startMs: number; endMs: number }) {
    setSelectedTimeRange(nextRange);
    setSearchOpen(true);
    setSearchMode('filter');
    if (viewMode !== 'source') {
      needsScrollSyncRef.current = true;
      setViewMode('source');
    }
    void runSearchOrFilter({
      mode: 'filter',
      query: searchQuery,
      exclude: excludeQuery,
      caseSens: caseSensitive,
      regex: useRegex,
      levels: selectedLevels,
      timeRange: nextRange,
    });
  }

  function handleSelectHistogramBucket(bucket: TimeHistogramBucket, extendRange: boolean) {
    const nextRange =
      extendRange && selectedTimeRange
        ? {
            startMs: Math.min(selectedTimeRange.startMs, bucket.start_ms),
            endMs: Math.max(selectedTimeRange.endMs, bucket.end_ms),
          }
        : { startMs: bucket.start_ms, endMs: bucket.end_ms };
    applyHistogramTimeRange(nextRange);
  }

  function handleSelectHistogramRange(range: { startMs: number; endMs: number }) {
    applyHistogramTimeRange(range);
  }

  function handleJumpToHistogramBucket(bucket: TimeHistogramBucket) {
    setViewMode('source');
    if (isFilterActive) {
      applyHistogramTimeRange({ startMs: bucket.start_ms, endMs: bucket.end_ms });
      return;
    }
    jumpToLine(bucket.start_line);
  }

  function handleZoomInHistogram(range: { startMs: number; endMs: number }) {
    if (range.endMs <= range.startMs) return;
    setHistogramZoomStack((prev) => [...prev, range]);
  }

  function handleZoomOutHistogram() {
    setHistogramZoomStack((prev) => prev.slice(0, -1));
  }

  function handleResetHistogramZoom() {
    setHistogramZoomStack([]);
  }

  function handleClearHistogramRange() {
    cancelPendingSearchTimers();
    setSelectedTimeRange(null);
    if (searchMode === 'filter') {
      void runSearchOrFilter({
        mode: 'filter',
        query: searchQuery,
        exclude: excludeQuery,
        caseSens: caseSensitive,
        regex: useRegex,
        levels: selectedLevels,
        timeRange: null,
      });
    }
  }

  const displayLines = isFilterActive ? filteredLines : lines;
  const displayRows = useMemo(
    () =>
      viewMode === 'source'
        ? groupStackTraces(
            displayLines,
            collapsedStackHeads,
            expandedStackHeads,
            foldAllStacks,
            focusedLine?.line_number ?? null,
          )
        : [],
    [
      viewMode,
      displayLines,
      collapsedStackHeads,
      expandedStackHeads,
      foldAllStacks,
      focusedLine?.line_number,
    ],
  );
  const formattedLineCount = new Intl.NumberFormat(i18n.language).format(totalLines);
  const isJsonFile = useMemo(() => {
    const ext = tab.metadata.mime_or_ext.trim().toLowerCase().replace(/^\./, '');
    const titleLower = tab.metadata.title.trim().toLowerCase();
    return (
      ext === 'json' ||
      ext === 'jsonc' ||
      ext === 'json5' ||
      ext === 'jsonl' ||
      ext === 'ndjson' ||
      /\.(?:json|jsonc|json5|jsonl|ndjson)$/.test(titleLower)
    );
  }, [tab.metadata.mime_or_ext, tab.metadata.title]);
  const isIgnoreDoc = useMemo(
    () => detectIgnoreFile(tab.metadata.mime_or_ext ?? '', tab.metadata.title),
    [tab.metadata.mime_or_ext, tab.metadata.title],
  );
  const configFormat = useMemo(
    () => detectConfigFormat(tab.metadata.mime_or_ext ?? '', tab.metadata.title),
    [tab.metadata.mime_or_ext, tab.metadata.title],
  );
  const isXmlDoc = useMemo(
    () => isXmlDocument(tab.metadata.mime_or_ext ?? '', tab.metadata.title),
    [tab.metadata.mime_or_ext, tab.metadata.title],
  );

  const clampedStartLine = Math.min(activeStartRow, maxStartLine);
  const currentTopPx =
    activeRowCount <= visibleRows || maxStartLine === 0
      ? 0
      : (clampedStartLine / maxStartLine) * maxScrollTop;

  // Synchronize container scrollTop with restored or mode-switched virtual offset before paint.
  useLayoutEffect(() => {
    if ((viewMode !== 'source' && viewMode !== 'csv_table') || !info || !needsScrollSyncRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    needsScrollSyncRef.current = false;
    el.scrollTop = currentTopPx;
    const appliedTop = el.scrollTop;
    lastScrollTopRef.current = appliedTop;
    programScrollTargetTopRef.current = appliedTop;
  }, [info, viewMode, currentTopPx]);

  // Horizontally scroll jumped highlight match into view once the target line renders.
  useLayoutEffect(() => {
    const target = pendingRevealRef.current;
    if (!target || viewMode !== 'source') return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const rowEl = scroller.querySelector(
      `[data-testid="log-line-${target.lineNumber}"]`,
    ) as HTMLElement | null;
    if (!rowEl) return;
    pendingRevealRef.current = null;
    if (wrap) return;
    const markEl =
      (target.slot !== undefined
        ? (rowEl.querySelector(`[data-highlight-slot="${target.slot}"]`) as HTMLElement | null)
        : null) ?? (rowEl.querySelector('mark') as HTMLElement | null);
    if (!markEl) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const markRect = markEl.getBoundingClientRect();
    if (scrollerRect.width > 0 && markRect.width > 0) {
      if (markRect.right > scrollerRect.right - 24 || markRect.left < scrollerRect.left + 80) {
        const deltaX = markRect.left - scrollerRect.left - Math.max(96, scrollerRect.width * 0.25);
        scroller.scrollLeft = Math.max(0, scroller.scrollLeft + deltaX);
      }
    }
  }, [lines, filteredLines, isFilterActive, viewMode, wrap]);

  const encodingGroups = useMemo(
    () => (info ? groupSupportedEncodings(info.supported_encodings, info.encoding) : []),
    [info],
  );
  const detectedEncoding = info?.detected_encoding ?? initialDetectedEncodingRef.current;
  const encodingModified = Boolean(
    info &&
      detectedEncoding &&
      info.encoding.toLowerCase() !== detectedEncoding.toLowerCase(),
  );

  const activeHitLine =
    searchHits[activeHitIdx]?.kind === 'text_byte_range'
      ? searchHits[activeHitIdx].line_hint
      : undefined;

  const groupedSearchHits = useMemo<GroupedSearchHitRow[]>(() => {
    if (searchHits.length === 0) return [];
    const grouped: GroupedSearchHitRow[] = [];
    const lineSlot = new Map<number, number>();
    for (let i = 0; i < searchHits.length; i++) {
      const hit = searchHits[i];
      if (hit.kind !== 'text_byte_range' || hit.line_hint == null) continue;
      const lineNo = hit.line_hint;
      const existing = lineSlot.get(lineNo);
      if (existing === undefined) {
        lineSlot.set(lineNo, grouped.length);
        grouped.push({ lineNumber: lineNo, hitCount: 1, firstHitIndex: i });
      } else {
        grouped[existing].hitCount += 1;
      }
    }
    return grouped;
  }, [searchHits]);

  const adaptiveCaps = useMemo(
    () =>
      resolveTextAdaptiveCapabilities({
        mimeOrExt: tab.metadata.mime_or_ext,
        title: tab.metadata.title,
        info,
        minimap,
        filterSummary,
        selectedLevels,
        forceLogMode,
        tailEnabled,
        foldAllStacks,
        includeStackTraces,
        histogramOpen,
        hasSelectedTimeRange: Boolean(selectedTimeRange),
        hasSearchHits: searchHits.length > 0,
      }),
    [
      tab.metadata.mime_or_ext,
      tab.metadata.title,
      info,
      minimap,
      filterSummary,
      selectedLevels,
      forceLogMode,
      tailEnabled,
      foldAllStacks,
      includeStackTraces,
      histogramOpen,
      selectedTimeRange,
      searchHits.length,
    ],
  );

  const syntaxLang = useMemo<SyntaxLanguage | null>(
    () =>
      adaptiveCaps.isLogProfile
        ? null
        : resolveSyntaxLanguage(tab.metadata.mime_or_ext, tab.metadata.title),
    [adaptiveCaps.isLogProfile, tab.metadata.mime_or_ext, tab.metadata.title],
  );

  const isProseEligible =
    adaptiveCaps.profile === 'plain' &&
    !info?.is_markdown &&
    !info?.is_csv &&
    !isJsonFile &&
    !isIgnoreDoc &&
    !configFormat &&
    !isXmlDoc;
  const showCodeOutlineBtn =
    syntaxLang !== null &&
    syntaxLang !== 'markdown' &&
    syntaxLang !== 'json' &&
    syntaxLang !== 'ignore';
  const codeOutline = useMemo(() => {
    if (!codeOutlineOpen || !syntaxLang || richRawText === null) return null;
    // Only the verified full text feeds the outline; the visible viewport is never a stand-in.
    return extractCodeOutlineWithMeta(richRawText, syntaxLang);
  }, [codeOutlineOpen, syntaxLang, richRawText]);
  const codeOutlineStatus: 'loading' | 'too_large' | 'unavailable' | 'ready' = richTooLarge
    ? 'too_large'
    : codeOutline
      ? 'ready'
      : richLoading
        ? 'loading'
        : 'unavailable';

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Streaming Search & Filter Bar + Multi-Term Chips */}
      <TextSearchFilterBar
        searchOpen={searchOpen}
        searchMode={searchMode}
        searchQuery={searchQuery}
        excludeQuery={excludeQuery}
        caseSensitive={caseSensitive}
        useRegex={useRegex}
        selectedLevels={selectedLevels}
        includeStackTraces={includeStackTraces}
        includeChips={includeChips}
        excludeChips={excludeChips}
        includeMode={includeMode}
        selectedTimeRange={selectedTimeRange}
        filterSummary={filterSummary}
        searchError={searchError}
        totalLines={totalLines}
        formattedLineCount={formattedLineCount}
        indexingIncomplete={Boolean(info && !info.indexing_complete)}
        searchHitsCount={
          viewMode === 'markdown' && searchMode === 'find' ? mdReaderHitCount : searchHits.length
        }
        maxSearchHits={MAX_SEARCH_HITS}
        activeHitIdx={
          viewMode === 'markdown' && searchMode === 'find' ? mdReaderHitIdx : activeHitIdx
        }
        searchScanning={searchScanning}
        resultsDrawerOpen={resultsDrawerOpen}
        historyOpen={historyOpen}
        searchHistory={searchHistory}
        adaptiveCaps={adaptiveCaps}
        searchBarContainerRef={searchBarContainerRef}
        searchInputRef={searchInputRef}
        onSelectFindMode={() => {
          cancelPendingSearchTimers();
          clearFilterViewState();
          setSearchMode('find');
          needsScrollSyncRef.current = true;
          void runSearchOrFilter({
            mode: 'find',
            query: searchQuery,
            exclude: excludeQuery,
            caseSens: caseSensitive,
            regex: useRegex,
            levels: selectedLevels,
          });
        }}
        onSelectFilterMode={() => {
          cancelPendingSearchTimers();
          setSearchMode('filter');
          if (viewMode !== 'source' && viewMode !== 'csv_table') {
            needsScrollSyncRef.current = true;
            setViewMode('source');
          }
          void runSearchOrFilter({
            mode: 'filter',
            query: searchQuery,
            exclude: excludeQuery,
            caseSens: caseSensitive,
            regex: useRegex,
            levels: selectedLevels,
          });
        }}
        onSearchQueryChange={(q) => {
          setSearchQuery(q);
          setHistoryCycleIdx(-1);
          if (!q) {
            cancelPendingSearchTimers();
            void runSearchOrFilter({
              mode: searchMode,
              query: '',
              exclude: excludeQuery,
              caseSens: caseSensitive,
              regex: useRegex,
              levels: selectedLevels,
            });
          } else {
            scheduleDebouncedSearch({
              mode: searchMode,
              query: q,
              exclude: excludeQuery,
              caseSens: caseSensitive,
              regex: useRegex,
              levels: selectedLevels,
            });
          }
        }}
        onSearchInputKeyDown={(e) => {
          if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            handleCycleHistory(e.key === 'ArrowUp' ? 1 : -1);
            return;
          }
          if (e.key === 'ArrowDown' && !searchQuery.trim()) {
            e.preventDefault();
            setHistoryOpen(true);
            return;
          }
          if (e.key === 'Backspace' && !searchQuery && includeChips.length > 0) {
            e.preventDefault();
            const last = includeChips[includeChips.length - 1];
            handleRemoveFilterChip('include', last.id);
            return;
          }
          if (e.key === 'Enter') {
            if (
              searchQuery.trim().length > 0 &&
              (searchMode === 'filter' || e.ctrlKey || e.metaKey)
            ) {
              e.preventDefault();
              handleCommitFilterChip('include', searchQuery);
              return;
            }
            if (searchDebounceRef.current !== null) {
              cancelPendingSearchTimers();
              void runSearchOrFilter({
                mode: searchMode,
                query: searchQuery,
                exclude: excludeQuery,
                caseSens: caseSensitive,
                regex: useRegex,
                levels: selectedLevels,
                commitHistoryMode: 'immediate',
              });
              if (viewMode === 'markdown' && searchMode === 'find' && mdReaderHitCount > 0) {
                stepSearchHit(e.shiftKey ? -1 : 1);
              }
              return;
            }
            commitHistoryEntry({
              mode: searchMode,
              query: searchQuery,
              exclude: excludeQuery,
              caseSens: caseSensitive,
              regex: useRegex,
              levels: selectedLevels,
            });
            if (searchMode === 'find') {
              stepSearchHit(e.shiftKey ? -1 : 1);
            } else {
              void runSearchOrFilter({
                mode: 'filter',
                query: searchQuery,
                exclude: excludeQuery,
                caseSens: caseSensitive,
                regex: useRegex,
                levels: selectedLevels,
                commitHistoryMode: 'immediate',
              });
            }
          }
        }}
        onClearSearchQuery={() => {
          cancelPendingSearchTimers();
          setSearchQuery('');
          setHistoryCycleIdx(-1);
          void runSearchOrFilter({
            mode: searchMode,
            query: '',
            exclude: excludeQuery,
            caseSens: caseSensitive,
            regex: useRegex,
            levels: selectedLevels,
          });
          searchInputRef.current?.focus();
        }}
        onToggleHistoryOpen={() => setHistoryOpen((open) => !open)}
        onCloseHistory={() => setHistoryOpen(false)}
        onApplyPreset={handleApplyPreset}
        onApplyHistory={handleApplyHistoryItem}
        onToggleHistoryPin={(id) => {
          setSearchHistory((prev) => {
            const next = togglePinHistoryItem(prev, id);
            saveSearchHistory(next);
            return next;
          });
        }}
        onRemoveHistoryItem={(id) => {
          setSearchHistory((prev) => {
            const next = removeHistoryItem(prev, id);
            saveSearchHistory(next);
            return next;
          });
        }}
        onSaveCurrentHistory={() => {
          commitHistoryEntry(
            {
              mode: searchMode,
              query: searchQuery,
              exclude: excludeQuery,
              includeTerms: includeChips,
              excludeTerms: excludeChips,
              combineMode: includeMode,
              caseSens: caseSensitive,
              regex: useRegex,
              levels: selectedLevels,
            },
            true,
          );
        }}
        onClearRecentHistory={() => {
          setSearchHistory((prev) => {
            const next = clearUnpinnedHistory(prev);
            saveSearchHistory(next);
            return next;
          });
        }}
        onCommitFilterChip={handleCommitFilterChip}
        onToggleFilterChip={handleToggleFilterChip}
        onRemoveFilterChip={handleRemoveFilterChip}
        onToggleIncludeMode={handleToggleIncludeMode}
        onToggleCaseSensitive={() => {
          cancelPendingSearchTimers();
          const next = !caseSensitive;
          setCaseSensitive(next);
          void runSearchOrFilter({
            mode: searchMode,
            query: searchQuery,
            exclude: excludeQuery,
            caseSens: next,
            regex: useRegex,
            levels: selectedLevels,
          });
        }}
        onToggleUseRegex={() => {
          cancelPendingSearchTimers();
          const next = !useRegex;
          setUseRegex(next);
          void runSearchOrFilter({
            mode: searchMode,
            query: searchQuery,
            exclude: excludeQuery,
            caseSens: caseSensitive,
            regex: next,
            levels: selectedLevels,
          });
        }}
        onExcludeQueryChange={(ex) => {
          setExcludeQuery(ex);
          if (!ex) {
            cancelPendingSearchTimers();
            void runSearchOrFilter({
              mode: searchMode,
              query: searchQuery,
              exclude: '',
              caseSens: caseSensitive,
              regex: useRegex,
              levels: selectedLevels,
            });
          } else {
            scheduleDebouncedSearch({
              mode: searchMode,
              query: searchQuery,
              exclude: ex,
              caseSens: caseSensitive,
              regex: useRegex,
              levels: selectedLevels,
            });
          }
        }}
        onExcludeInputKeyDown={(e) => {
          if (e.key === 'Backspace' && !excludeQuery && excludeChips.length > 0) {
            e.preventDefault();
            const last = excludeChips[excludeChips.length - 1];
            handleRemoveFilterChip('exclude', last.id);
            return;
          }
          if (e.key === 'Enter') {
            if (excludeQuery.trim().length > 0) {
              e.preventDefault();
              handleCommitFilterChip('exclude', excludeQuery);
              return;
            }
            cancelPendingSearchTimers();
            void runSearchOrFilter({
              mode: searchMode,
              query: searchQuery,
              exclude: excludeQuery,
              caseSens: caseSensitive,
              regex: useRegex,
              levels: selectedLevels,
              commitHistoryMode: 'immediate',
            });
          }
        }}
        onClearExcludeQuery={() => {
          cancelPendingSearchTimers();
          setExcludeQuery('');
          void runSearchOrFilter({
            mode: searchMode,
            query: searchQuery,
            exclude: '',
            caseSens: caseSensitive,
            regex: useRegex,
            levels: selectedLevels,
          });
        }}
        onToggleLevel={handleToggleLevel}
        onToggleIncludeStacks={handleToggleIncludeStacks}
        onClearAllFilters={handleClearAllFilters}
        onStepSearchHit={stepSearchHit}
        onToggleResultsDrawer={() => setResultsDrawerOpen((open) => !open)}
        onCloseSearchBar={closeSearchBarAndReset}
      />

      {/* Highlight Keyword Chips Bar */}
      <TextHighlightBar
        highlightRules={highlightRules}
        newHighlightInput={newHighlightInput}
        onNewHighlightInputChange={setNewHighlightInput}
        onAddHighlightRule={handleAddHighlightRule}
        onToggleHighlightRule={handleToggleHighlightRule}
        onRemoveHighlightRule={handleRemoveHighlightRule}
        onJumpHighlightRule={(rule, backward) => void handleJumpHighlightRule(rule, backward)}
        onFilterAllHighlights={handleFilterAllHighlights}
        onClearAllHighlights={() => setHighlightRules([])}
      />

      {/* Collapsible Time-Distribution & Error-Spike Incident Timeline */}
      {histogramOpen && viewMode !== 'markdown' && (
        <LogHistogramPanel
          histogram={histogram}
          loading={histogramLoading}
          selectedRange={selectedTimeRange}
          canZoomOut={histogramZoomStack.length > 0}
          currentViewportRatio={(() => {
            if (!histogram?.has_timestamps || histogram.min_ms == null || histogram.max_ms == null) {
              return null;
            }
            const span = histogram.max_ms - histogram.min_ms;
            if (span > 0) {
              const firstVisible = displayLines[0]?.text ?? focusedLine?.text ?? '';
              const ts = firstVisible ? extractJsTimestampMs(firstVisible) : null;
              if (ts != null) {
                const ratio = (ts - histogram.min_ms) / span;
                if (ratio >= 0 && ratio <= 1) return ratio;
              }
            }
            if (!isFilterActive && histogramZoomStack.length === 0 && totalLines > 1) {
              return Math.min(1, Math.max(0, startLine / (totalLines - 1)));
            }
            return null;
          })()}
          onSelectBucket={handleSelectHistogramBucket}
          onSelectRange={handleSelectHistogramRange}
          onJumpToBucket={handleJumpToHistogramBucket}
          onZoomIn={handleZoomInHistogram}
          onZoomOut={handleZoomOutHistogram}
          onResetZoom={handleResetHistogramZoom}
          onClearRange={handleClearHistogramRange}
          onClose={() => setHistogramOpen(false)}
        />
      )}

      {/* Tail Truncation / Rotation Notice */}
      {tailNotice && (
        <div
          data-testid="tail-event-notice"
          className="flex items-center justify-between gap-2 border-b border-[var(--ov-border)] bg-[var(--ov-surface)] px-3 py-1 text-xs text-[var(--ov-fg)]"
        >
          <span>{tailNotice}</span>
          <button
            type="button"
            onClick={() => setTailNotice(null)}
            className="ov-btn-ghost text-[11px]"
          >
            ×
          </button>
        </div>
      )}

      {/* Main Content Area + Shared Bookmarks Panel */}
      <div className="relative flex min-h-0 flex-1">
      {viewMode === 'markdown' ? (
        <MarkdownViewerPane
          docId={tab.doc_id}
          html={markdownHtml}
          fontSize={fontSize}
          widthMode={mdWidthMode}
          tocOpen={mdTocOpen}
          searchQuery={searchOpen && searchMode === 'find' ? searchQuery : ''}
          caseSensitive={caseSensitive}
          useRegex={useRegex}
          readerHitIndex={mdReaderHitIdx}
          onCloseToc={() => setMdTocOpen(false)}
          onSwitchToSource={() => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
          }}
          onTocCountChange={setMdTocCount}
          onReaderSearchCountChange={(count) => {
            setMdReaderHitCount(count);
            setMdReaderHitIdx(0);
          }}
        />
      ) : viewMode === 'json_tree' ? (
        <JsonTreeView
          docId={tab.doc_id}
          fileSize={info?.file_size ?? tab.metadata.size_bytes ?? 0}
          rawJson={jsonRawText}
          loading={jsonLoading}
          tooLarge={jsonTooLarge}
          fontSize={fontSize}
          onSwitchToSource={() => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
          }}
          onJumpToSourceLine={(lineNum) => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
            setFocusedLine({
              line_number: lineNum,
              byte_offset: 0,
              text: '',
              truncated: false,
              total_line_bytes: 0,
            });
            jumpToLine(lineNum);
          }}
        />
      ) : viewMode === 'ignore_rules' ? (
        <IgnoreRulesView
          rawText={ignoreRawText}
          loading={ignoreLoading}
          tooLarge={ignoreTooLarge}
          fontSize={fontSize}
          onSwitchToSource={() => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
          }}
          onJumpToSourceLine={(lineNum) => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
            setFocusedLine({
              line_number: lineNum,
              byte_offset: 0,
              text: '',
              truncated: false,
              total_line_bytes: 0,
            });
            jumpToLine(lineNum);
          }}
        />
      ) : viewMode === 'config_view' && configFormat ? (
        <ConfigStructuredView
          format={configFormat}
          rawText={richRawText}
          loading={richLoading}
          tooLarge={richTooLarge}
          fontSize={fontSize}
          onSwitchToSource={() => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
          }}
          onJumpToSourceLine={(lineNum) => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
            setFocusedLine({
              line_number: lineNum,
              byte_offset: 0,
              text: '',
              truncated: false,
              total_line_bytes: 0,
            });
            jumpToLine(lineNum);
          }}
        />
      ) : viewMode === 'xml_tree' ? (
        <XmlTreeView
          rawText={richRawText}
          loading={richLoading}
          tooLarge={richTooLarge}
          fontSize={fontSize}
          onSwitchToSource={() => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
          }}
          onJumpToSourceLine={(lineNum) => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
            setFocusedLine({
              line_number: lineNum,
              byte_offset: 0,
              text: '',
              truncated: false,
              total_line_bytes: 0,
            });
            jumpToLine(lineNum);
          }}
        />
      ) : viewMode === 'prose_reader' ? (
        <ProseReaderView
          rawText={richRawText}
          loading={richLoading}
          tooLarge={richTooLarge}
          fontSize={fontSize}
          searchQuery={searchOpen && searchMode === 'find' ? searchQuery : ''}
          caseSensitive={caseSensitive}
          useRegex={useRegex}
          onSwitchToSource={() => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
          }}
          onJumpToSourceLine={(lineNum) => {
            needsScrollSyncRef.current = true;
            setViewMode('source');
            setFocusedLine({
              line_number: lineNum,
              byte_offset: 0,
              text: '',
              truncated: false,
              total_line_bytes: 0,
            });
            jumpToLine(lineNum);
          }}
        />
      ) : (
        <div className="relative flex min-h-0 flex-1">
          <div
            ref={scrollRef}
            tabIndex={-1}
            onScroll={handleScroll}
            onMouseUp={() => {
              const sel = window.getSelection()?.toString().trim() ?? '';
              if (/^[A-Za-z_$][A-Za-z0-9_$]{1,63}$/.test(sel)) {
                setSelectedWord(sel);
              } else if (selectedWord) {
                setSelectedWord('');
              }
            }}
            data-testid="text-virtual-scroller"
            className="ov-text-mono relative min-h-0 flex-1 overflow-auto outline-none"
            style={{ fontSize: `${fontSize}px`, lineHeight: `${lineHeight}px` }}
          >
            <div
              style={{
                ...(needsVirtualScroll
                  ? { height: `${totalVirtualHeight}px` }
                  : { minHeight: `${totalVirtualHeight}px` }),
                minWidth: '100%',
              }}
            >
              <div
                data-testid="text-viewport-layer"
                style={{
                  position: 'sticky',
                  top: 0,
                  ...(needsVirtualScroll
                    ? { height: `${viewportHeight}px`, overflowY: 'clip' as const }
                    : undefined),
                  width: wrap ? '100%' : 'max-content',
                  minWidth: '100%',
                }}
              >
                {viewMode === 'csv_table' ? (
                  <CsvTableView
                    lines={isFilterActive ? filteredLines : lines}
                    headerRawLine={
                      csvHeaderLine ?? (lines[0]?.line_number === 0 ? lines[0].text : null)
                    }
                    isTsv={tab.metadata.mime_or_ext.toLowerCase() === 'tsv'}
                    totalLines={totalLines}
                    filterQuery={csvFilterQuery}
                    onFilterQueryChange={handleCsvFilterChange}
                    filterPending={csvFilterPending || (isCsvFilterActive && isFilterScanning)}
                    externalMatchedLines={
                      isCsvFilterActive ? (filterSummary?.matched_lines ?? 0) : null
                    }
                    externalFilterTruncated={Boolean(
                      isCsvFilterActive && filterSummary?.truncated,
                    )}
                  />
                ) : (
                  <TextLineViewport
                    displayRows={displayRows}
                    isFilterActive={isFilterActive}
                    filterSummary={filterSummary}
                    activeHitLine={activeHitLine}
                    focusedLineNumber={focusedLine?.line_number ?? null}
                    adaptiveCaps={adaptiveCaps}
                    syntaxLang={syntaxLang}
                    selectedWord={selectedWord}
                    isCsvSource={Boolean(info?.is_csv)}
                    isTsvSource={tab.metadata.mime_or_ext.toLowerCase() === 'tsv'}
                    searchOpen={searchOpen}
                    searchQuery={searchQuery}
                    includeChips={includeChips}
                    caseSensitive={caseSensitive}
                    useRegex={useRegex}
                    highlightRules={highlightRules}
                    expandedContexts={expandedContexts}
                    bookmarks={bookmarks}
                    wrap={wrap}
                    onFocusLine={setFocusedLine}
                    onInspectLine={setInspectedLine}
                    onOpenContextMenu={setContextMenu}
                    onToggleBookmark={handleToggleBookmark}
                    onToggleStackHead={handleToggleStackHead}
                    onToggleContext={(lineNum, radius) => void handleToggleContext(lineNum, radius)}
                    onJumpFromFilteredToSource={handleJumpFromFilteredToSource}
                    onClearAllFilters={handleClearAllFilters}
                  />
                )}
              </div>
            </div>

            {/* Smart Tail Auto-Paused Floating Resume Banner */}
            {tailEnabled && tailPaused && (
              <div
                data-testid="tail-paused-banner"
                className="ov-popover fixed end-6 bottom-9 z-30 flex items-center gap-2 rounded-full px-3 py-1 text-xs"
              >
                <span>{t('text_viewer.tail_paused')}</span>
                {pendingTailLines > 0 && (
                  <span className="ov-num font-mono text-[11px] font-semibold">
                    {t('text_viewer.tail_new_lines', { count: pendingTailLines })}
                  </span>
                )}
                <button
                  type="button"
                  data-testid="tail-resume-btn"
                  onClick={handleResumeTail}
                  className="rounded-full bg-[var(--ov-fg)] px-2 py-0.5 text-[11px] font-medium text-[var(--ov-bg)] hover:opacity-85"
                >
                  {t('text_viewer.tail_resume')}
                </button>
              </div>
            )}
          </div>

          {viewMode === 'source' && !isFilterActive && adaptiveCaps.showLogMinimap && (
            <LogMinimapRuler
              minimap={minimap}
              currentStartLine={startLine}
              visibleRows={visibleRows}
              totalLines={totalLines}
              onJumpRatio={handleMinimapJumpRatio}
            />
          )}

          {viewMode === 'source' && codeOutlineOpen && (
            <CodeOutlinePanel
              items={codeOutline?.items ?? []}
              truncated={codeOutline?.truncated ?? false}
              status={codeOutlineStatus}
              activeLine={focusedLine?.line_number ?? startLine}
              onJumpLine={(lineNum) => {
                setFocusedLine({
                  line_number: lineNum,
                  byte_offset: 0,
                  text: '',
                  truncated: false,
                  total_line_bytes: 0,
                });
                jumpToLine(lineNum);
              }}
              onClose={() => setCodeOutlineOpen(false)}
            />
          )}

          {inspectedLine && (
            <LogInspectorDrawer
              docId={tab.doc_id}
              line={inspectedLine}
              onClose={() => setInspectedLine(null)}
              onIncludeField={(token) => handleQuickFilter('include', token)}
              onExcludeField={(token) => handleQuickFilter('exclude', token)}
              onHighlightField={(token) => handleAddHighlightRule(token)}
            />
          )}
        </div>
      )}

      {bookmarksOpen && (
        <LogBookmarksPanel
          bookmarks={bookmarks}
          onJumpToLine={(lineNum) => {
            clearFilterViewState();
            needsScrollSyncRef.current = true;
            setSearchMode('find');
            setViewMode('source');
            pendingRevealRef.current = { lineNumber: lineNum };
            setFocusedLine({
              line_number: lineNum,
              byte_offset: 0,
              text: '',
              truncated: false,
              total_line_bytes: 0,
            });
            jumpToLine(lineNum);
          }}
          onStepBookmark={handleStepBookmark}
          onUpdateNote={handleUpdateBookmarkNote}
          onRemoveBookmark={handleRemoveBookmark}
          onClearBookmarks={handleClearBookmarks}
          onOpenExport={() => {
            setExportStatusMsg(null);
            setExportOpen(true);
          }}
          onClose={() => setBookmarksOpen(false)}
        />
      )}
      </div>

      {/* Collapsible Streaming Search Results Drawer */}
      <SearchResultsDrawer
        open={resultsDrawerOpen && searchMode === 'find'}
        docId={tab.doc_id}
        cacheResetKey={String(drawerCacheEpoch)}
        groupedHits={groupedSearchHits}
        totalRawHits={searchHits.length}
        hitsTruncated={searchHits.length >= MAX_SEARCH_HITS}
        activeLineNumber={activeHitLine ?? null}
        scanning={searchScanning}
        query={[
          ...includeChips
            .filter((c) => c.enabled && c.term.trim().length > 0)
            .map((c) => c.term),
          ...(searchQuery.trim().length > 0 ? [searchQuery] : []),
        ]}
        caseSensitive={caseSensitive}
        useRegex={useRegex}
        onJumpLine={(lineNumber, firstHitIndex) => {
          setActiveHitIdx(firstHitIndex);
          jumpAndRevealSearchLine(lineNumber);
        }}
        onFocusEditor={() => scrollRef.current?.focus()}
        onStopScan={() => {
          setSearchScanning(false);
          if (activeSearchIdRef.current > 0) {
            void engineClient.requestCancel(activeSearchIdRef.current);
          }
          flushPendingHitBatch();
        }}
        onClose={() => setResultsDrawerOpen(false)}
      />

      {/* Selection / Line Right-Click Quick Context Menu */}
      <TextContextMenu
        menu={contextMenu}
        menuRef={contextMenuRef}
        onHighlightSelection={handleAddHighlightRule}
        onQuickFilter={handleQuickFilter}
        onInspectLine={setInspectedLine}
        onClose={() => setContextMenu(null)}
      />

      <GoToDialog
        open={gotoOpen}
        error={gotoError}
        onSubmit={(q) => void handleGoToSubmit(q)}
        onClose={() => {
          setGotoOpen(false);
          setGotoError(null);
        }}
      />

      <ExportExcerptDialog
        open={exportOpen}
        defaultSource={bookmarks.length > 0 && !isFilterActive ? 'bookmarks' : 'filtered'}
        bookmarkCount={bookmarks.length}
        bookmarkSpanRange={
          bookmarks.length >= 2
            ? `#${bookmarks[0].lineNumber + 1} ~ #${bookmarks[bookmarks.length - 1].lineNumber + 1}`
            : null
        }
        bookmarkSpanLines={
          bookmarks.length >= 2
            ? bookmarks[bookmarks.length - 1].lineNumber - bookmarks[0].lineNumber + 1
            : 0
        }
        statusMessage={exportStatusMsg}
        onCopy={(req) => void handleCopyExcerpt(req)}
        onSave={(req) => void handleSaveExcerpt(req)}
        onClose={() => setExportOpen(false)}
      />

      {/* Document-Specific Menu Bar & Status Bar Controls */}
      <TextViewerControls
        info={info}
        wrap={wrap}
        fontSize={fontSize}
        viewMode={viewMode}
        mdTocOpen={mdTocOpen}
        mdTocCount={mdTocCount}
        mdWidthMode={mdWidthMode}
        isJsonFile={isJsonFile}
        isIgnoreFile={isIgnoreDoc}
        isConfigFile={Boolean(configFormat)}
        isXmlFile={isXmlDoc}
        isProseEligible={isProseEligible}
        showCodeOutlineBtn={showCodeOutlineBtn}
        codeOutlineOpen={codeOutlineOpen}
        searchOpen={searchOpen}
        bookmarksOpen={bookmarksOpen}
        bookmarkCount={bookmarks.length}
        tailEnabled={tailEnabled}
        toolsMenuOpen={toolsMenuOpen}
        toolsMenuWrapRef={toolsMenuWrapRef}
        foldAllStacks={foldAllStacks}
        histogramOpen={histogramOpen}
        hasSelectedTimeRange={Boolean(selectedTimeRange)}
        forceLogMode={forceLogMode}
        gotoOpen={gotoOpen}
        exportOpen={exportOpen}
        adaptiveCaps={adaptiveCaps}
        totalLines={totalLines}
        formattedLineCount={formattedLineCount}
        startLine={startLine}
        displayLineNumber={
          isFilterActive
            ? (filteredLines[0]?.line_number ?? filterStartIndex) + 1
            : startLine + 1
        }
        encodingGroups={encodingGroups}
        encodingModified={encodingModified}
        detectedEncoding={detectedEncoding}
        onToggleWrap={() => setWrap((w) => !w)}
        onDecreaseFont={() => setFontSize((s) => Math.max(11, s - 1))}
        onIncreaseFont={() => setFontSize((s) => Math.min(26, s + 1))}
        onToggleMarkdown={() => void handleToggleMarkdown()}
        onToggleMdToc={() => setMdTocOpen((open) => !open)}
        onCycleMdWidth={() =>
          setMdWidthMode((m) => (m === 'standard' ? 'wide' : m === 'wide' ? 'full' : 'standard'))
        }
        onPrintMarkdown={() => window.print()}
        onToggleCsvTable={() => {
          if (viewMode === 'csv_table') {
            if (csvFilterQuery.trim().length > 0) {
              if (csvFilterTimerRef.current !== null) {
                window.clearTimeout(csvFilterTimerRef.current);
                csvFilterTimerRef.current = null;
              }
              setCsvFilterQuery('');
              setCsvFilterPending(false);
              if (searchMode !== 'filter') {
                clearFilterViewState();
              }
            }
            needsScrollSyncRef.current = true;
            setViewMode('source');
          } else {
            setViewMode('csv_table');
          }
        }}
        onToggleJsonTree={() => void handleToggleJsonTree()}
        onToggleIgnoreRules={() => void handleToggleIgnoreRules()}
        onToggleConfigView={() => void handleToggleRichMode('config_view')}
        onToggleXmlTree={() => void handleToggleRichMode('xml_tree')}
        onToggleProseReader={() => void handleToggleRichMode('prose_reader')}
        onToggleCodeOutline={() => void handleToggleCodeOutline()}
        onToggleSearch={() => {
          if (searchOpen) {
            closeSearchBarAndReset();
          } else {
            setSearchOpen(true);
            window.setTimeout(() => searchInputRef.current?.focus(), 0);
          }
        }}
        onToggleBookmarks={() => setBookmarksOpen((open) => !open)}
        onToggleTail={handleToggleTail}
        onToggleToolsMenu={() => setToolsMenuOpen((open) => !open)}
        onOpenGoTo={() => {
          setToolsMenuOpen(false);
          setGotoError(null);
          setGotoOpen((open) => !open);
        }}
        onToggleFoldAllStacks={() => {
          setToolsMenuOpen(false);
          handleToggleFoldAllStacks();
        }}
        onToggleHistogram={() => {
          setToolsMenuOpen(false);
          setHistogramOpen((open) => !open);
        }}
        onOpenExport={() => {
          setToolsMenuOpen(false);
          setExportStatusMsg(null);
          setExportOpen((open) => !open);
        }}
        onToggleForceLogMode={() => {
          setToolsMenuOpen(false);
          setForceLogMode((prev) => !prev);
        }}
        onEncodingChange={(enc) => void handleEncodingChange(enc)}
      />
    </div>
  );
}
