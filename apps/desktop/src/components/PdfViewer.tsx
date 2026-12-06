import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconChevronLeft,
  IconChevronRight,
  IconCursorText,
  IconFitPage,
  IconFitWidth,
  IconHand,
  IconInfo,
  IconPresentation,
  IconReadingGuide,
  IconRotateCcw,
  IconRotateCw,
  IconSearch,
  IconSidebar,
  IconSplitPane,
} from './Icons';
import { ViewerMenuControls, ViewerStatusItems } from './ShellSlots';
import { PdfGoToPagePopover } from './pdf/PdfGoToPagePopover';
import { PdfLinkPeekCard, type PdfLinkPeekState } from './pdf/PdfLinkPeekCard';
import { PdfPageSurface, type PdfSurfaceHighlightRect } from './pdf/PdfPageSurface';
import { PdfPasswordGate } from './pdf/PdfPasswordGate';
import { PdfPresentationOverlay } from './pdf/PdfPresentationOverlay';
import { PdfPropertiesModal } from './pdf/PdfPropertiesModal';
import { PdfReadingGuideOverlay } from './pdf/PdfReadingGuideOverlay';
import {
  PdfSelectionContextMenu,
  type PdfSelectionMenuState,
} from './pdf/PdfSelectionContextMenu';
import { PdfSidebarPanel, findActiveOutlineIndex } from './pdf/PdfSidebarPanel';
import { PdfSplitPane } from './pdf/PdfSplitPane';
import {
  PDF_CSS_PT_SCALE,
  ZOOM_PRESETS,
  clampPdfZoom,
  computeFullPageRenderScale,
  computeNormalizedViewportCrop,
  getDevicePixelRatioSafe,
  getRotatedPageCssSize,
  getRotatedPagePts,
  normalizeRotation,
  shouldUseCropRendering,
  stepPdfZoom,
  transformRectForRotation,
  type PdfRotation,
  type ViewportBox,
} from './pdf/pdfGeometry';
import {
  buildSpreadRows,
  extractPdfSelectionText,
  findSpreadRowIndex,
  resolvePdfPaperVisual,
  smartJoinPdfSelection,
  unifySpreadPairContentBoxes,
} from './pdf/pdfReadingHelpers';
import { engineClient, nextEngineRequestId } from '../services/engineClient';
import {
  useAppStore,
  type PdfFitMode,
  type PdfInteractionMode,
  type PdfLayoutMode,
  type PdfPaperToneMode,
  type PdfSidebarMode,
  type PdfTabViewState,
} from '../store/appStore';
import { registerViewerFlusher } from '../utils/viewerFlush';
import { registerViewportFitController } from '../utils/viewportFitRegistry';
import type {
  AnchorCoordinate,
  DocBookmarkItem,
  DocOpenResponse,
  PdfContentBox,
  PdfDocumentAnnotationItem,
  PdfDocumentInfo,
  PdfSearchMatch,
} from '../types/engine';

const PDFIUM_PLUGIN_ID = 'omniview.viewer.pdfium';
const PAGE_GAP_PX = 16;
const STAGE_PAD_PX = 20;
const MAX_NAV_HISTORY = 50;
const EMPTY_HIGHLIGHTS: PdfSurfaceHighlightRect[] = [];

interface PdfViewerProps {
  tab: DocOpenResponse;
  onOpenUri?: (uri: string) => void;
}

interface PersistedPdfState extends PdfTabViewState {
  searchOpen?: boolean;
  searchQuery?: string;
}

interface NavHistorySpot {
  pageIndex: number;
  normY: number;
}

interface PendingZoomAnchor {
  ratio: number;
  anchorX: number;
  anchorY: number;
  prevScrollLeft: number;
  prevScrollTop: number;
  continuous: boolean;
  anchorRowIdx: number;
  rowFracY: number;
}

function isForeignModalOpen(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"][aria-modal="true"]:not([data-testid="pdf-presentation-overlay"])',
    ),
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function isInteractiveControlTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
  const role = target.getAttribute('role');
  return (
    role === 'button' ||
    role === 'menuitem' ||
    role === 'tab' ||
    role === 'checkbox' ||
    role === 'switch' ||
    role === 'link'
  );
}

function parsePersistedPdfState(
  raw: Record<string, unknown> | null | undefined,
): PersistedPdfState | null {
  if (!raw || typeof raw !== 'object') return null;
  const currentPage =
    typeof raw.currentPage === 'number' && Number.isFinite(raw.currentPage)
      ? Math.max(0, Math.floor(raw.currentPage))
      : 0;
  const scrollNormY =
    typeof raw.scrollNormY === 'number' && Number.isFinite(raw.scrollNormY)
      ? Math.max(0, Math.min(1, raw.scrollNormY))
      : 0;
  const zoom =
    typeof raw.zoom === 'number' && Number.isFinite(raw.zoom)
      ? clampPdfZoom(raw.zoom)
      : 1.0;
  const layout: PdfLayoutMode =
    raw.layout === 'continuous' ||
    raw.layout === 'continuous_spread' ||
    raw.layout === 'single' ||
    raw.layout === 'spread'
      ? raw.layout
      : 'continuous';
  const sidebar: PdfSidebarMode =
    raw.sidebar === 'none' ||
    raw.sidebar === 'outline' ||
    raw.sidebar === 'thumbs' ||
    raw.sidebar === 'bookmarks' ||
    raw.sidebar === 'annotations' ||
    raw.sidebar === 'attachments' ||
    raw.sidebar === 'search'
      ? raw.sidebar
      : 'outline';
  const rotation = normalizeRotation(typeof raw.rotation === 'number' ? raw.rotation : 0);
  const fitMode: PdfFitMode =
    raw.fitMode === 'fit_width' || raw.fitMode === 'fit_page' || raw.fitMode === 'custom'
      ? raw.fitMode
      : 'custom';
  const interactionMode: PdfInteractionMode =
    raw.interactionMode === 'hand' || raw.interactionMode === 'select'
      ? raw.interactionMode
      : 'select';
  const paperTone: PdfPaperToneMode =
    raw.paperTone === 'original' || raw.paperTone === 'theme' || raw.paperTone === 'dark_soft'
      ? raw.paperTone
      : 'theme';
  const coverPage = typeof raw.coverPage === 'boolean' ? raw.coverPage : true;
  const trimMargins = typeof raw.trimMargins === 'boolean' ? raw.trimMargins : false;
  const searchOpen = typeof raw.searchOpen === 'boolean' ? raw.searchOpen : false;
  const searchQuery = typeof raw.searchQuery === 'string' ? raw.searchQuery : '';
  return {
    currentPage,
    scrollNormY,
    zoom,
    layout,
    sidebar,
    rotation,
    fitMode,
    interactionMode,
    paperTone,
    coverPage,
    trimMargins,
    searchOpen,
    searchQuery,
  };
}

function nextPaperTone(cur: PdfPaperToneMode): PdfPaperToneMode {
  if (cur === 'theme') return 'original';
  if (cur === 'original') return 'dark_soft';
  return 'theme';
}

export function PdfViewer({ tab, onOpenUri }: PdfViewerProps) {
  const { t, i18n } = useTranslation('common');
  const theme = useAppStore((s) => s.theme);
  const zenMode = useAppStore((s) => s.zenMode);
  const setZenMode = useAppStore((s) => s.setZenMode);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const readingGuideOverlayRef = useRef<HTMLDivElement | null>(null);
  const readingGuideYRef = useRef<number>(220);
  const scrollRafRef = useRef<number | null>(null);
  const captureSpotRef = useRef<() => NavHistorySpot>(() => ({ pageIndex: 0, normY: 0 }));
  const activeSearchIdRef = useRef<number>(0);
  const searchDebounceRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const landingFlashTimerRef = useRef<number | null>(null);
  const peekOpenTimerRef = useRef<number | null>(null);
  const peekCloseTimerRef = useRef<number | null>(null);

  // Cursor-centered zoom scroll anchor (logical row-fractional anchor prevents gap drift)
  const pendingZoomScrollRef = useRef<PendingZoomAnchor | null>(null);
  const programmaticJumpRef = useRef<{ pageIndex: number; scrollTop: number; ts: number } | null>(
    null,
  );
  const lastExecutedSearchRef = useRef<{
    query: string;
    caseSensitive: boolean;
    wholeWord: boolean;
  } | null>(null);
  const restoredSearchTriggeredRef = useRef<boolean>(false);
  const prevLayoutRef = useRef<PdfLayoutMode | null>(null);

  // Hand-panning pointer state
  const panDragRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    startScrollLeft: number;
    startScrollTop: number;
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    startScrollLeft: 0,
    startScrollTop: 0,
  });
  const spaceHeldRef = useRef<boolean>(false);
  const spaceDraggedRef = useRef<boolean>(false);
  const wheelPageTurnCooldownRef = useRef<number>(0);
  const stepPageRef = useRef<(direction: -1 | 1) => void>(() => {});

  const savedView =
    (useAppStore.getState().pdfViewStates[tab.doc_id] as PersistedPdfState | undefined) ??
    parsePersistedPdfState(tab.view_state);
  const initialAnchorPage =
    tab.last_anchor?.kind === 'pdf_page_rect' ? Math.max(0, tab.last_anchor.page_index) : 0;
  const initialScrollNormYRef = useRef<number>(
    savedView?.scrollNormY && savedView.scrollNormY > 0
      ? savedView.scrollNormY
      : tab.last_anchor?.kind === 'pdf_page_rect' && tab.last_anchor.y > 0
        ? Math.max(0, Math.min(1, tab.last_anchor.y))
        : 0,
  );

  const [info, setInfo] = useState<PdfDocumentInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(
    savedView?.currentPage ?? initialAnchorPage,
  );
  const [zoom, setZoom] = useState<number>(
    savedView?.zoom ??
      (typeof tab.zoom_scale === 'number' && tab.zoom_scale > 0
        ? clampPdfZoom(tab.zoom_scale)
        : 1.0),
  );
  const [rotation, setRotation] = useState<PdfRotation>(normalizeRotation(savedView?.rotation));
  const [layout, setLayout] = useState<PdfLayoutMode>(savedView?.layout ?? 'continuous');
  const [sidebar, setSidebar] = useState<PdfSidebarMode>(savedView?.sidebar ?? 'outline');
  const lastOpenSidebarRef = useRef<Exclude<PdfSidebarMode, 'none'>>(
    savedView?.sidebar && savedView.sidebar !== 'none' ? savedView.sidebar : 'outline',
  );
  const initialDefaultFitMode: PdfFitMode = (() => {
    if (savedView?.fitMode) return savedView.fitMode;
    const pref = useAppStore.getState().defaultFitMode;
    if (pref === 'fit_width') return 'fit_width';
    if (pref === 'fit_page') return 'fit_page';
    return 'custom';
  })();
  const [fitMode, setFitMode] = useState<PdfFitMode>(initialDefaultFitMode);
  const [interactionMode, setInteractionMode] = useState<PdfInteractionMode>(
    savedView?.interactionMode ?? 'select',
  );
  const [paperTone, setPaperTone] = useState<PdfPaperToneMode>(savedView?.paperTone ?? 'theme');
  const [coverPage, setCoverPage] = useState<boolean>(savedView?.coverPage ?? true);
  const [trimMargins, setTrimMargins] = useState<boolean>(savedView?.trimMargins ?? false);
  const [contentBoxes, setContentBoxes] = useState<Record<number, PdfContentBox>>({});
  const fetchingBoxesRef = useRef<Set<number>>(new Set());

  // Navigation Back / Forward history stack
  const [navHistory, setNavHistory] = useState<{
    entries: NavHistorySpot[];
    cursor: number;
  }>({ entries: [], cursor: -1 });

  // Persisted SQLite bookmarks for this PDF
  const [bookmarks, setBookmarks] = useState<DocBookmarkItem[]>([]);

  const [spaceHandActive, setSpaceHandActive] = useState<boolean>(false);
  const [isDraggingPan, setIsDraggingPan] = useState<boolean>(false);
  const [gotoOpen, setGotoOpen] = useState<boolean>(false);
  const [propertiesOpen, setPropertiesOpen] = useState<boolean>(false);
  const [selectionMenu, setSelectionMenu] = useState<PdfSelectionMenuState | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [landingFlash, setLandingFlash] = useState<{ pageIndex: number; normY: number } | null>(
    null,
  );
  const [splitOpen, setSplitOpen] = useState<boolean>(false);
  const [splitPage, setSplitPage] = useState<number>(0);
  const [presentationOpen, setPresentationOpen] = useState<boolean>(false);
  const [readingGuideOpen, setReadingGuideOpen] = useState<boolean>(false);
  const [readingGuideBandPx, setReadingGuideBandPx] = useState<number>(64);
  const [openToolbarMenu, setOpenToolbarMenu] = useState<'none' | 'zoom' | 'view' | 'more'>('none');
  const zoomMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const viewMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const moreToolsWrapRef = useRef<HTMLDivElement | null>(null);

  const [viewportBox, setViewportBox] = useState<ViewportBox>({
    scrollLeft: 0,
    scrollTop: 0,
    width: 860,
    height: 640,
  });

  // On-demand plugin install UI state
  const [installing, setInstalling] = useState<boolean>(false);
  const [receivedBytes, setReceivedBytes] = useState<number>(0);
  const [installError, setInstallError] = useState<string | null>(null);

  // Password-protected PDF unlock state (session-only, never persisted)
  const [unlocking, setUnlocking] = useState<boolean>(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // Rich search state (case sensitive, whole word, multi-rect highlights, grouped context snippets)
  const [searchOpen, setSearchOpen] = useState<boolean>(savedView?.searchOpen ?? false);
  const [searchQuery, setSearchQuery] = useState<string>(savedView?.searchQuery ?? '');
  const [searchCaseSensitive, setSearchCaseSensitive] = useState<boolean>(false);
  const [searchWholeWord, setSearchWholeWord] = useState<boolean>(false);
  const [searching, setSearching] = useState<boolean>(false);
  const [searchProgress, setSearchProgress] = useState<{ scanned: number; total: number } | null>(
    null,
  );
  const [highlightsMuted, setHighlightsMuted] = useState<boolean>(false);
  const [searchMatches, setSearchMatches] = useState<PdfSearchMatch[]>([]);
  const [searchTruncated, setSearchTruncated] = useState<boolean>(false);
  const [searchScannedNoText, setSearchScannedNoText] = useState<boolean>(false);
  const [activeMatchIdx, setActiveMatchIdx] = useState<number>(0);
  const [linkPeek, setLinkPeek] = useState<PdfLinkPeekState | null>(null);
  const [docAnnotations, setDocAnnotations] = useState<PdfDocumentAnnotationItem[]>([]);
  const [annotationsLoaded, setAnnotationsLoaded] = useState<boolean>(false);
  const [annotationsLoading, setAnnotationsLoading] = useState<boolean>(false);
  const [printing, setPrinting] = useState<boolean>(false);

  const nextReqId = useCallback(() => nextEngineRequestId(), []);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current);
      }
      if (landingFlashTimerRef.current !== null) {
        window.clearTimeout(landingFlashTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
      if (peekOpenTimerRef.current !== null) {
        window.clearTimeout(peekOpenTimerRef.current);
      }
      if (peekCloseTimerRef.current !== null) {
        window.clearTimeout(peekCloseTimerRef.current);
      }
      setZenMode(false);
    };
  }, [setZenMode]);

  useEffect(() => {
    if (openToolbarMenu === 'none') return;
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return;
      const inZoom = zoomMenuWrapRef.current?.contains(e.target) ?? false;
      const inView = viewMenuWrapRef.current?.contains(e.target) ?? false;
      const inMore = moreToolsWrapRef.current?.contains(e.target) ?? false;
      if (!inZoom && !inView && !inMore) {
        setOpenToolbarMenu('none');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenToolbarMenu('none');
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openToolbarMenu]);

  const triggerLandingFlash = useCallback((pageIndex: number, normY: number) => {
    setLandingFlash({ pageIndex, normY });
    if (landingFlashTimerRef.current !== null) {
      window.clearTimeout(landingFlashTimerRef.current);
    }
    landingFlashTimerRef.current = window.setTimeout(() => {
      setLandingFlash(null);
      landingFlashTimerRef.current = null;
    }, 1300);
  }, []);

  const isDocReady = Boolean(info && info.plugin_installed && !info.password_required);
  const isContinuousLayout = layout === 'continuous' || layout === 'continuous_spread';
  const isSpreadLayout = layout === 'spread' || layout === 'continuous_spread';
  const effectiveHandMode = interactionMode === 'hand' || spaceHandActive;

  const setSidebarTracked = useCallback((next: PdfSidebarMode) => {
    if (next !== 'none') {
      lastOpenSidebarRef.current = next;
    }
    setSidebar(next);
  }, []);

  const latestRef = useRef({
    currentPage,
    zoom,
    rotation,
    layout,
    sidebar,
    fitMode,
    interactionMode,
    paperTone,
    coverPage,
    trimMargins,
    searchOpen,
    searchQuery,
    ready: false,
  });
  latestRef.current = {
    currentPage,
    zoom,
    rotation,
    layout,
    sidebar,
    fitMode,
    interactionMode,
    paperTone,
    coverPage,
    trimMargins,
    searchOpen,
    searchQuery,
    ready: isDocReady,
  };

  const persistPdfState = useCallback(async () => {
    const s = latestRef.current;
    if (!s.ready) return;
    const docId = tab.doc_id;
    const store = useAppStore.getState();
    const spot = captureSpotRef.current();
    const scrollNormY = Number(spot.normY.toFixed(4));
    const viewSnapshot: Record<string, unknown> = {
      currentPage: s.currentPage,
      scrollNormY,
      zoom: s.zoom,
      rotation: s.rotation,
      layout: s.layout,
      sidebar: s.sidebar,
      fitMode: s.fitMode,
      interactionMode: s.interactionMode,
      paperTone: s.paperTone,
      coverPage: s.coverPage,
      trimMargins: s.trimMargins,
      searchOpen: s.searchOpen,
      searchQuery: s.searchQuery,
    };
    store.setPdfViewState(docId, {
      currentPage: s.currentPage,
      scrollNormY,
      zoom: s.zoom,
      rotation: s.rotation,
      layout: s.layout,
      sidebar: s.sidebar,
      fitMode: s.fitMode,
      interactionMode: s.interactionMode,
      paperTone: s.paperTone,
      coverPage: s.coverPage,
      trimMargins: s.trimMargins,
      searchOpen: s.searchOpen,
      searchQuery: s.searchQuery,
    });
    const anchor: AnchorCoordinate = {
      kind: 'pdf_page_rect',
      page_index: s.currentPage,
      x: 0,
      y: scrollNormY,
      w: 1,
      h: 1,
    };
    store.updateTabAnchor(docId, anchor);
    store.updateTabViewState(docId, viewSnapshot, s.zoom);
    await engineClient.docSaveReadingState(docId, anchor, s.zoom, viewSnapshot);
  }, [tab.doc_id]);

  // Register flusher & persist tab state on unmount
  useEffect(() => {
    const unregister = registerViewerFlusher(tab.doc_id, persistPdfState);
    return () => {
      unregister();
      void persistPdfState();
    };
  }, [tab.doc_id, persistPdfState]);

  // Listen to plugin download progress & streaming PDF search progress batches
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void engineClient
      .onEngineEvent((evt) => {
        if (evt.event === 'plugin_download_progress' && evt.plugin_id === PDFIUM_PLUGIN_ID) {
          setReceivedBytes(evt.received_bytes);
        } else if (
          evt.event === 'pdf_search_progress' &&
          evt.doc_id === tab.doc_id &&
          evt.request_id === activeSearchIdRef.current
        ) {
          setSearchProgress({ scanned: evt.scanned_pages, total: evt.total_pages });
          if (Array.isArray(evt.matches) && evt.matches.length > 0) {
            setSearchMatches((prev) => [...prev, ...evt.matches]);
          }
          if (evt.truncated) {
            setSearchTruncated(true);
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      if (unlisten) unlisten();
    };
  }, [tab.doc_id]);

  const loadInfo = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await engineClient.pdfGetInfo(tab.doc_id);
      setInfo(res);
      if (res.plugin_installed && !res.password_required && res.page_count > 0) {
        setCurrentPage((p) => Math.min(p, res.page_count - 1));
      }
    } catch {
      setLoadError(t('pdf_viewer.load_failed'));
    }
  }, [tab.doc_id, t]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  // Load persisted SQLite bookmarks for this PDF
  useEffect(() => {
    let cancelled = false;
    void engineClient
      .docListBookmarks(tab.doc_id)
      .then((items) => {
        if (!cancelled) setBookmarks(items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tab.doc_id]);

  // Reset cached content boxes, nav history, and P3 overlays when switching doc
  useEffect(() => {
    setContentBoxes({});
    fetchingBoxesRef.current.clear();
    setNavHistory({ entries: [], cursor: -1 });
    setSplitOpen(false);
    setPresentationOpen(false);
    setLandingFlash(null);
    setLinkPeek(null);
    setSearchProgress(null);
    setHighlightsMuted(false);
    lastExecutedSearchRef.current = null;
    restoredSearchTriggeredRef.current = false;
    prevLayoutRef.current = null;
  }, [tab.doc_id]);

  // Observe viewport size
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      setViewportBox((prev) => ({
        scrollLeft: el.scrollLeft,
        scrollTop: el.scrollTop,
        width: el.clientWidth > 0 ? el.clientWidth : prev.width,
        height: el.clientHeight > 0 ? el.clientHeight : prev.height,
      }));
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [isDocReady]);

  // Debounced anchor & full view state save
  useEffect(() => {
    if (!isDocReady) return;
    const timer = window.setTimeout(() => {
      void persistPdfState();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    tab.doc_id,
    isDocReady,
    currentPage,
    zoom,
    rotation,
    layout,
    sidebar,
    fitMode,
    interactionMode,
    paperTone,
    coverPage,
    trimMargins,
    searchOpen,
    searchQuery,
    persistPdfState,
  ]);

  // Spread rows for `spread` & `continuous_spread` (respecting Cover Page toggle)
  const spreadRows = useMemo(() => {
    if (!info || !isDocReady) return [] as number[][];
    return buildSpreadRows(info.pages.length, coverPage);
  }, [info, isDocReady, coverPage]);

  // In two-page spread modes, unify facing pages' trimmed boxes so left/right edges align flush.
  const effectiveContentBoxes = useMemo(() => {
    if (!trimMargins) return {} as Record<number, PdfContentBox>;
    if (!isSpreadLayout) return contentBoxes;
    const unified: Record<number, PdfContentBox> = {};
    for (const row of spreadRows) {
      if (row.length === 2) {
        const [leftIdx, rightIdx] = row;
        const [uLeft, uRight] = unifySpreadPairContentBoxes(
          contentBoxes[leftIdx],
          contentBoxes[rightIdx],
        );
        if (uLeft) unified[leftIdx] = uLeft;
        if (uRight) unified[rightIdx] = uRight;
      } else if (row.length === 1) {
        const solo = contentBoxes[row[0]];
        if (solo) unified[row[0]] = solo;
      }
    }
    return unified;
  }, [trimMargins, isSpreadLayout, spreadRows, contentBoxes]);

  const getPageDisplayBox = useCallback(
    (pageIndex: number) => {
      const m = info?.pages[pageIndex];
      if (!m) {
        return {
          fullW: 612,
          fullH: 792,
          outerW: 612,
          outerH: 792,
          trimBox: null as PdfContentBox | null,
          rotatedTrim: null as PdfContentBox | null,
        };
      }
      const { widthPx: fullW, heightPx: fullH } = getRotatedPageCssSize(m, zoom, rotation);
      const trimBox = trimMargins ? effectiveContentBoxes[pageIndex] ?? null : null;
      const rotatedTrim = trimBox ? transformRectForRotation(trimBox, rotation) : null;
      const outerW = rotatedTrim ? Math.max(120, Math.round(fullW * rotatedTrim.w)) : fullW;
      const outerH = rotatedTrim ? Math.max(120, Math.round(fullH * rotatedTrim.h)) : fullH;
      return { fullW, fullH, outerW, outerH, trimBox, rotatedTrim };
    },
    [info, zoom, rotation, trimMargins, effectiveContentBoxes],
  );

  // Virtualized row layout for both `continuous` and `continuous_spread`
  const continuousRowLayout = useMemo(() => {
    if (!info || !isDocReady) {
      return {
        rows: [] as number[][],
        rowOffsets: [] as number[],
        rowHeights: [] as number[],
        rowWidths: [] as number[],
        pageToRow: [] as number[],
        totalHeight: 0,
        maxWidth: 0,
      };
    }
    const rows: number[][] =
      layout === 'continuous_spread'
        ? spreadRows
        : info.pages.map((p) => [p.page_index]);

    const rowOffsets: number[] = [];
    const rowHeights: number[] = [];
    const rowWidths: number[] = [];
    const pageToRow = new Array<number>(info.pages.length).fill(0);
    let y = PAGE_GAP_PX;
    let maxWidth = 0;

    for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
      const rowPages = rows[rIdx];
      let rowH = 0;
      let rowW = 0;
      for (let i = 0; i < rowPages.length; i += 1) {
        const pIdx = rowPages[i];
        pageToRow[pIdx] = rIdx;
        const { outerW, outerH } = getPageDisplayBox(pIdx);
        if (outerH > rowH) rowH = outerH;
        rowW += outerW + (i > 0 ? PAGE_GAP_PX : 0);
      }
      rowOffsets.push(y);
      rowHeights.push(rowH);
      rowWidths.push(rowW);
      if (rowW > maxWidth) maxWidth = rowW;
      y += rowH + PAGE_GAP_PX;
    }

    return {
      rows,
      rowOffsets,
      rowHeights,
      rowWidths,
      pageToRow,
      totalHeight: y,
      maxWidth,
    };
  }, [info, isDocReady, layout, spreadRows, getPageDisplayBox]);

  const computeFitZoom = useCallback(
    (mode: 'fit_width' | 'fit_page', pageOverride?: number): number | null => {
      if (!info || info.pages.length === 0) return null;
      const containerW = Math.max(240, (stageRef.current?.clientWidth || viewportBox.width) - 48);
      const containerH = Math.max(240, (stageRef.current?.clientHeight || viewportBox.height) - 48);
      const pIdx = Math.min(pageOverride ?? latestRef.current.currentPage, info.pages.length - 1);
      const page = info.pages[pIdx] ?? info.pages[0];
      const { widthPt, heightPt } = getRotatedPagePts(page, rotation);
      const rawTrim = trimMargins ? effectiveContentBoxes[pIdx] : undefined;
      const rotTrim = rawTrim ? transformRectForRotation(rawTrim, rotation) : null;
      const effWpt = widthPt * (rotTrim ? rotTrim.w : 1);
      const effHpt = heightPt * (rotTrim ? rotTrim.h : 1);

      const spreadTwoUp = isSpreadLayout && !(coverPage && pIdx === 0 && info.pages.length > 1);
      const widthDivisor = spreadTwoUp
        ? effWpt * 2 * PDF_CSS_PT_SCALE + PAGE_GAP_PX
        : effWpt * PDF_CSS_PT_SCALE;
      const fitW = containerW / Math.max(1, widthDivisor);
      if (mode === 'fit_width') {
        return clampPdfZoom(fitW);
      }
      const fitH = containerH / Math.max(1, effHpt * PDF_CSS_PT_SCALE);
      return clampPdfZoom(Math.min(fitW, fitH));
    },
    [
      info,
      rotation,
      isSpreadLayout,
      coverPage,
      trimMargins,
      effectiveContentBoxes,
      viewportBox.width,
      viewportBox.height,
    ],
  );

  const applyZoom = useCallback(
    (
      nextZoomRaw: number,
      anchor?: { clientX: number; clientY: number },
      nextFitMode: PdfFitMode = 'custom',
    ) => {
      const nextZoom = clampPdfZoom(nextZoomRaw);
      const prevZoom = latestRef.current.zoom;
      setFitMode(nextFitMode);
      if (Math.abs(nextZoom - prevZoom) < 0.001) return;
      latestRef.current.zoom = nextZoom;
      const el = stageRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const anchorX = anchor ? anchor.clientX - rect.left : el.clientWidth / 2;
        const anchorY = anchor ? anchor.clientY - rect.top : el.clientHeight / 2;
        let anchorRowIdx = 0;
        let rowFracY = 0;
        if (isContinuousLayout && continuousRowLayout.rowOffsets.length > 0) {
          const docY = Math.max(0, el.scrollTop + anchorY - STAGE_PAD_PX);
          for (let r = 0; r < continuousRowLayout.rowOffsets.length; r += 1) {
            if (continuousRowLayout.rowOffsets[r] <= docY) {
              anchorRowIdx = r;
            } else {
              break;
            }
          }
          const rOff = continuousRowLayout.rowOffsets[anchorRowIdx] ?? 0;
          const rH = Math.max(1, continuousRowLayout.rowHeights[anchorRowIdx] ?? 1);
          rowFracY = Math.max(0, Math.min(1, (docY - rOff) / rH));
        }
        pendingZoomScrollRef.current = {
          ratio: nextZoom / prevZoom,
          anchorX,
          anchorY,
          prevScrollLeft: el.scrollLeft,
          prevScrollTop: el.scrollTop,
          continuous: isContinuousLayout,
          anchorRowIdx,
          rowFracY,
        };
      }
      setZoom(nextZoom);
    },
    [isContinuousLayout, continuousRowLayout.rowOffsets, continuousRowLayout.rowHeights],
  );

  // Keep active Fit Width / Fit Page in sync with stage resize, rotation, layout, or trim change
  // (in continuous mode, do NOT re-zoom on every scroll page change to avoid mixed-page jitter)
  const fitPageDep = isContinuousLayout ? 0 : currentPage;
  useEffect(() => {
    if (!isDocReady || fitMode === 'custom') return;
    const next = computeFitZoom(fitMode, isContinuousLayout ? latestRef.current.currentPage : fitPageDep);
    if (next !== null && Math.abs(next - latestRef.current.zoom) >= 0.01) {
      applyZoom(next, undefined, fitMode);
    }
  }, [isDocReady, fitMode, isContinuousLayout, fitPageDep, computeFitZoom, applyZoom]);

  // Restore scroll position around logical row/cursor anchor immediately after zoomed DOM updates
  useLayoutEffect(() => {
    const pending = pendingZoomScrollRef.current;
    const el = stageRef.current;
    if (!pending || !el) return;
    pendingZoomScrollRef.current = null;
    const nextLeft = Math.max(
      0,
      (pending.prevScrollLeft + pending.anchorX) * pending.ratio - pending.anchorX,
    );
    let nextTop: number;
    if (
      pending.continuous &&
      isContinuousLayout &&
      pending.anchorRowIdx < continuousRowLayout.rowOffsets.length
    ) {
      const rOff = continuousRowLayout.rowOffsets[pending.anchorRowIdx] ?? 0;
      const rH = Math.max(1, continuousRowLayout.rowHeights[pending.anchorRowIdx] ?? 1);
      nextTop = Math.max(0, STAGE_PAD_PX + rOff + pending.rowFracY * rH - pending.anchorY);
    } else {
      nextTop = Math.max(
        0,
        (pending.prevScrollTop + pending.anchorY) * pending.ratio - pending.anchorY,
      );
    }
    el.scrollLeft = nextLeft;
    el.scrollTop = nextTop;
    setViewportBox((prev) => ({
      ...prev,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    }));
  }, [zoom, rotation, isContinuousLayout, continuousRowLayout]);

  const jumpToPageDirect = useCallback(
    (
      targetPage: number,
      targetNormY?: number,
      opts?: { alignTop?: boolean; targetNormX?: number; alreadyRotated?: boolean },
    ): number => {
      if (!info || info.page_count === 0) return 0;
      const clamped = Math.max(0, Math.min(targetPage, info.page_count - 1));
      setCurrentPage(clamped);
      let nextTop = 0;
      const el = stageRef.current;
      const vh = el?.clientHeight || viewportBox.height;
      const { fullW, fullH, rotatedTrim } = getPageDisplayBox(clamped);

      let effNormY: number | undefined = targetNormY;
      let effNormX: number | undefined = opts?.targetNormX;
      if (targetNormY !== undefined && !opts?.alreadyRotated && rotation !== 0) {
        const pt = transformRectForRotation(
          { x: opts?.targetNormX ?? 0.5, y: targetNormY, w: 0, h: 0 },
          rotation,
        );
        effNormY = Math.max(0, Math.min(1, pt.y));
        if (opts?.targetNormX !== undefined || rotation === 90 || rotation === 270) {
          effNormX = Math.max(0, Math.min(1, pt.x));
        }
      }

      if (isContinuousLayout) {
        const rowIdx = continuousRowLayout.pageToRow[clamped] ?? 0;
        const rowY = continuousRowLayout.rowOffsets[rowIdx] ?? 0;
        if (effNormY !== undefined) {
          const relY = rotatedTrim ? (effNormY - rotatedTrim.y) * fullH : effNormY * fullH;
          nextTop = opts?.alignTop
            ? Math.max(0, STAGE_PAD_PX + rowY + relY)
            : Math.max(0, STAGE_PAD_PX + rowY + relY - Math.round(vh * 0.42));
        } else {
          nextTop = Math.max(0, STAGE_PAD_PX + rowY - PAGE_GAP_PX);
        }
        programmaticJumpRef.current = { pageIndex: clamped, scrollTop: nextTop, ts: Date.now() };
        if (el) {
          el.scrollTop = nextTop;
        }
        setViewportBox((prev) => ({ ...prev, scrollTop: nextTop }));
      } else {
        if (effNormY !== undefined) {
          const relY = rotatedTrim ? (effNormY - rotatedTrim.y) * fullH : effNormY * fullH;
          nextTop = opts?.alignTop
            ? Math.max(0, STAGE_PAD_PX + relY)
            : Math.max(0, STAGE_PAD_PX + relY - Math.round(vh * 0.42));
        } else {
          nextTop = 0;
        }
        if (el) {
          el.scrollTop = nextTop;
        }
        setViewportBox((prev) => ({ ...prev, scrollTop: nextTop }));
      }

      if (el && effNormX !== undefined && el.scrollWidth > el.clientWidth) {
        const relX = rotatedTrim
          ? (effNormX - rotatedTrim.x) * fullW
          : effNormX * fullW;
        const nextLeft = Math.max(0, STAGE_PAD_PX + relX - Math.round(el.clientWidth * 0.42));
        el.scrollLeft = nextLeft;
        setViewportBox((prev) => ({ ...prev, scrollLeft: el.scrollLeft }));
      }
      return nextTop;
    },
    [
      info,
      isContinuousLayout,
      rotation,
      continuousRowLayout.pageToRow,
      continuousRowLayout.rowOffsets,
      getPageDisplayBox,
      viewportBox.height,
    ],
  );

  const captureCurrentSpot = useCallback((): NavHistorySpot => {
    const pIdx = latestRef.current.currentPage;
    const scrollTop = stageRef.current?.scrollTop ?? viewportBox.scrollTop;
    if (isContinuousLayout && continuousRowLayout.rowOffsets.length > 0) {
      const rowIdx = continuousRowLayout.pageToRow[pIdx] ?? 0;
      const rowY = continuousRowLayout.rowOffsets[rowIdx] ?? 0;
      const rowH = Math.max(1, continuousRowLayout.rowHeights[rowIdx] ?? 1);
      const normY = Math.max(0, Math.min(1, (scrollTop - STAGE_PAD_PX - rowY) / rowH));
      return { pageIndex: pIdx, normY };
    }
    const { outerH } = getPageDisplayBox(pIdx);
    const normY = Math.max(0, Math.min(1, (scrollTop - STAGE_PAD_PX) / Math.max(1, outerH)));
    return { pageIndex: pIdx, normY };
  }, [
    viewportBox.scrollTop,
    isContinuousLayout,
    continuousRowLayout.pageToRow,
    continuousRowLayout.rowOffsets,
    continuousRowLayout.rowHeights,
    getPageDisplayBox,
  ]);
  captureSpotRef.current = captureCurrentSpot;

  /** Jumps to target page (and optional normalized Y/X center) while recording zoom-independent Back/Forward history. */
  const navigateWithHistory = useCallback(
    (
      targetPage: number,
      targetNormY?: number | null,
      flashLanding = false,
      targetNormX?: number | null,
      alreadyRotated = false,
    ) => {
      if (!info || info.page_count === 0) return;
      const clamped = Math.max(0, Math.min(targetPage, info.page_count - 1));
      const normY =
        typeof targetNormY === 'number' && Number.isFinite(targetNormY)
          ? Math.max(0, Math.min(1, targetNormY))
          : undefined;
      const normX =
        typeof targetNormX === 'number' && Number.isFinite(targetNormX)
          ? Math.max(0, Math.min(1, targetNormX))
          : undefined;
      const curSpot = captureCurrentSpot();
      jumpToPageDirect(
        clamped,
        normY,
        normX !== undefined || alreadyRotated
          ? { ...(normX !== undefined ? { targetNormX: normX } : {}), alreadyRotated }
          : undefined,
      );
      if (flashLanding && normY !== undefined) {
        triggerLandingFlash(clamped, normY);
      }
      const destSpot: NavHistorySpot = { pageIndex: clamped, normY: normY ?? 0 };

      if (
        curSpot.pageIndex === destSpot.pageIndex &&
        Math.abs(curSpot.normY - destSpot.normY) < 0.03
      ) {
        return;
      }

      setNavHistory((prev) => {
        const base =
          prev.cursor >= 0 ? prev.entries.slice(0, prev.cursor + 1) : [];
        const nextEntries = [...base];
        const last = nextEntries[nextEntries.length - 1];
        if (
          !last ||
          last.pageIndex !== curSpot.pageIndex ||
          Math.abs(last.normY - curSpot.normY) >= 0.03
        ) {
          nextEntries.push(curSpot);
        }
        nextEntries.push(destSpot);
        const trimmed =
          nextEntries.length > MAX_NAV_HISTORY
            ? nextEntries.slice(nextEntries.length - MAX_NAV_HISTORY)
            : nextEntries;
        return { entries: trimmed, cursor: trimmed.length - 1 };
      });
    },
    [info, captureCurrentSpot, jumpToPageDirect, triggerLandingFlash],
  );

  const canGoBack = navHistory.cursor > 0;
  const canGoForward =
    navHistory.cursor >= 0 && navHistory.cursor + 1 < navHistory.entries.length;

  const goBack = useCallback(() => {
    if (navHistory.cursor <= 0) return;
    const nextCursor = navHistory.cursor - 1;
    const spot = navHistory.entries[nextCursor];
    if (!spot) return;
    setNavHistory((prev) => ({ ...prev, cursor: nextCursor }));
    jumpToPageDirect(spot.pageIndex, spot.normY > 0.005 ? spot.normY : undefined, {
      alignTop: true,
    });
  }, [navHistory, jumpToPageDirect]);

  const goForward = useCallback(() => {
    if (navHistory.cursor < 0 || navHistory.cursor + 1 >= navHistory.entries.length) return;
    const nextCursor = navHistory.cursor + 1;
    const spot = navHistory.entries[nextCursor];
    if (!spot) return;
    setNavHistory((prev) => ({ ...prev, cursor: nextCursor }));
    jumpToPageDirect(spot.pageIndex, spot.normY > 0.005 ? spot.normY : undefined, {
      alignTop: true,
    });
  }, [navHistory, jumpToPageDirect]);

  const stepPage = useCallback(
    (direction: -1 | 1) => {
      if (!info || info.page_count === 0) return;
      if (isSpreadLayout && spreadRows.length > 0) {
        const curRow = findSpreadRowIndex(spreadRows, currentPage);
        const nextRow = Math.max(0, Math.min(spreadRows.length - 1, curRow + direction));
        const nextFirstPage = spreadRows[nextRow]?.[0] ?? 0;
        jumpToPageDirect(nextFirstPage);
        return;
      }
      jumpToPageDirect(currentPage + direction);
    },
    [info, isSpreadLayout, spreadRows, currentPage, jumpToPageDirect],
  );
  stepPageRef.current = stepPage;

  const scrollOrStepPaged = useCallback(
    (direction: -1 | 1) => {
      const el = stageRef.current;
      if (el && el.scrollHeight > el.clientHeight + 4) {
        const stepPx = Math.max(200, Math.round(el.clientHeight * 0.85));
        if (direction > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 4) {
          el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + stepPx);
          return;
        }
        if (direction < 0 && el.scrollTop > 4) {
          el.scrollTop = Math.max(0, el.scrollTop - stepPx);
          return;
        }
      }
      stepPage(direction);
    },
    [stepPage],
  );

  // Align scroll position when document becomes ready (restoring intra-page normY) OR when switching layouts
  useLayoutEffect(() => {
    if (!isDocReady) return;
    const prevLayout = prevLayoutRef.current;
    prevLayoutRef.current = layout;
    const restoreNormY = prevLayout === null ? initialScrollNormYRef.current : 0;
    if (prevLayout === null) {
      initialScrollNormYRef.current = 0;
    }
    if (!isContinuousLayout) {
      if (restoreNormY > 0.005) {
        const { outerH } = getPageDisplayBox(latestRef.current.currentPage);
        const nextTop = Math.max(0, STAGE_PAD_PX + Math.round(restoreNormY * outerH));
        if (stageRef.current) stageRef.current.scrollTop = nextTop;
        setViewportBox((prev) => ({ ...prev, scrollTop: nextTop }));
      } else if (prevLayout !== null && prevLayout !== layout) {
        if (stageRef.current) {
          stageRef.current.scrollTop = 0;
        }
        setViewportBox((prev) => ({ ...prev, scrollTop: 0 }));
      }
      return;
    }
    const enteredContinuous = prevLayout === null || prevLayout !== layout;
    if (!enteredContinuous) return;
    const targetPage = latestRef.current.currentPage;
    if (targetPage > 0 || restoreNormY > 0.005 || prevLayout !== null) {
      const rowIdx = continuousRowLayout.pageToRow[targetPage] ?? 0;
      const y = continuousRowLayout.rowOffsets[rowIdx] ?? 0;
      const rowH = continuousRowLayout.rowHeights[rowIdx] ?? 0;
      const nextTop =
        restoreNormY > 0.005
          ? Math.max(0, STAGE_PAD_PX + y + Math.round(restoreNormY * rowH))
          : Math.max(0, STAGE_PAD_PX + y - PAGE_GAP_PX);
      programmaticJumpRef.current = { pageIndex: targetPage, scrollTop: nextTop, ts: Date.now() };
      if (stageRef.current) {
        stageRef.current.scrollTop = nextTop;
      }
      setViewportBox((prev) => ({ ...prev, scrollTop: nextTop }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDocReady, layout]);

  // Ctrl + Wheel cursor-centered zoom & single/spread edge wheel page turning (non-passive)
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !isDocReady) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0018);
        const clampedFactor = Math.min(1.35, Math.max(0.74, factor));
        applyZoom(latestRef.current.zoom * clampedFactor, {
          clientX: e.clientX,
          clientY: e.clientY,
        });
        return;
      }
      const curLayout = latestRef.current.layout;
      if (curLayout !== 'single' && curLayout !== 'spread') return;
      if (Math.abs(e.deltaY) < 4 || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      const atTop = el.scrollTop <= 2;
      if (e.deltaY > 0 && atBottom) {
        e.preventDefault();
        const now = Date.now();
        if (now - wheelPageTurnCooldownRef.current >= 260) {
          wheelPageTurnCooldownRef.current = now;
          stepPageRef.current(1);
        }
      } else if (e.deltaY < 0 && atTop) {
        e.preventDefault();
        const now = Date.now();
        if (now - wheelPageTurnCooldownRef.current >= 260) {
          wheelPageTurnCooldownRef.current = now;
          stepPageRef.current(-1);
        }
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [isDocReady, applyZoom]);

  // Visible rows & page indices
  const visibleRowIndices = useMemo<number[]>(() => {
    if (!info || !isDocReady || info.pages.length === 0) return [];
    if (!isContinuousLayout) return [];
    const minY = Math.max(0, viewportBox.scrollTop - 300);
    const maxY = viewportBox.scrollTop + viewportBox.height + 300;
    const out: number[] = [];
    for (let r = 0; r < continuousRowLayout.rows.length; r += 1) {
      const top = continuousRowLayout.rowOffsets[r] ?? 0;
      const bottom = top + (continuousRowLayout.rowHeights[r] ?? 0);
      if (bottom >= minY && top <= maxY) {
        out.push(r);
      }
    }
    if (out.length === 0 && continuousRowLayout.rows.length > 0) {
      out.push(continuousRowLayout.pageToRow[Math.min(currentPage, info.pages.length - 1)] ?? 0);
    }
    return out;
  }, [
    info,
    isDocReady,
    isContinuousLayout,
    viewportBox.scrollTop,
    viewportBox.height,
    continuousRowLayout,
    currentPage,
  ]);

  const visibleIndices = useMemo<number[]>(() => {
    if (!info || !isDocReady || info.pages.length === 0) return [];
    if (layout === 'single') {
      return [Math.min(currentPage, info.pages.length - 1)];
    }
    if (layout === 'spread') {
      const rowIdx = findSpreadRowIndex(spreadRows, currentPage);
      return spreadRows[rowIdx] ?? [0];
    }
    const pages: number[] = [];
    for (const rIdx of visibleRowIndices) {
      const row = continuousRowLayout.rows[rIdx];
      if (row) pages.push(...row);
    }
    return pages;
  }, [info, isDocReady, layout, currentPage, spreadRows, visibleRowIndices, continuousRowLayout.rows]);

  const contentBoxesRef = useRef<Record<number, PdfContentBox>>({});
  contentBoxesRef.current = contentBoxes;

  // Lazily compute & cache trimmed content boxes for visible pages (plus split pane page) when Auto Margin Trim is ON.
  // Deliberately omits `contentBoxes` from deps so page 0 resolving never cancels in-flight page 1 fetches.
  useEffect(() => {
    if (!isDocReady || !trimMargins) return;
    const targetPages = splitOpen
      ? Array.from(new Set([...visibleIndices, splitPage]))
      : visibleIndices;
    if (targetPages.length === 0) return;
    let cancelled = false;
    const activeDocId = tab.doc_id;
    for (const pIdx of targetPages) {
      if (contentBoxesRef.current[pIdx] || fetchingBoxesRef.current.has(pIdx)) continue;
      fetchingBoxesRef.current.add(pIdx);
      void engineClient
        .pdfGetPageContentBox(activeDocId, pIdx)
        .then((box) => {
          if (!cancelled) {
            setContentBoxes((prev) => (prev[pIdx] ? prev : { ...prev, [pIdx]: box }));
          }
        })
        .catch(() => {})
        .finally(() => {
          fetchingBoxesRef.current.delete(pIdx);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [tab.doc_id, isDocReady, trimMargins, visibleIndices, splitOpen, splitPage]);

  // Background adjacent page prefetch
  useEffect(() => {
    if (!info || !isDocReady || info.page_count <= 1) return;
    const step = isSpreadLayout ? 2 : 1;
    const candidates: number[] = [];
    for (const delta of [1, -1, step + 1]) {
      const idx = currentPage + delta;
      if (idx >= 0 && idx < info.page_count && !candidates.includes(idx)) {
        candidates.push(idx);
      }
    }
    if (candidates.length === 0) return;
    const dpr = getDevicePixelRatioSafe();
    const scale = computeFullPageRenderScale(zoom, dpr);
    const timer = window.setTimeout(() => {
      void engineClient.pdfPrefetchPages(tab.doc_id, candidates, scale, rotation);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [tab.doc_id, info, isDocReady, currentPage, zoom, rotation, isSpreadLayout]);

  const rotateBy = useCallback((deltaDeg: number) => {
    setRotation((prev) => normalizeRotation(prev + deltaDeg));
  }, []);

  // Bookmark CRUD helpers
  const addBookmarkForPage = useCallback(
    async (pageIndex: number, customTitle?: string) => {
      const pMetric = info?.pages[pageIndex];
      const pageNumLabel = pMetric?.label?.trim() || String(pageIndex + 1);
      const title =
        customTitle?.trim() ||
        t('pdf_viewer.bookmark_default_title', { page: pageNumLabel });
      const saved = await engineClient.docUpsertBookmark(tab.doc_id, null, title, {
        kind: 'pdf_page_rect',
        page_index: pageIndex,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
      });
      setBookmarks((prev) => {
        const filtered = prev.filter((b) => b.id !== saved.id);
        return [...filtered, saved];
      });
      showToast(t('pdf_viewer.toast_bookmark_added'));
    },
    [info?.pages, tab.doc_id, t, showToast],
  );

  const handleDeleteBookmark = useCallback(
    async (bookmarkId: string) => {
      await engineClient.docDeleteBookmark(tab.doc_id, bookmarkId);
      setBookmarks((prev) => prev.filter((b) => b.id !== bookmarkId));
    },
    [tab.doc_id],
  );

  const handleClearBookmarks = useCallback(async () => {
    await engineClient.docClearBookmarks(tab.doc_id);
    setBookmarks([]);
  }, [tab.doc_id]);

  // Rich detailed search execution (supports live streaming batches & highlight unmuting)
  const focusSearchMatch = useCallback(
    (matches: PdfSearchMatch[], idx: number) => {
      const target = matches[idx];
      if (!target) return;
      setHighlightsMuted(false);
      setActiveMatchIdx(idx);
      const firstRect = target.rects[0];
      const transformed = firstRect
        ? transformRectForRotation(firstRect, latestRef.current.rotation)
        : null;
      navigateWithHistory(target.page_index, transformed?.y, false, transformed?.x, true);
    },
    [navigateWithHistory],
  );

  const closeSearchAndReset = useCallback(() => {
    const prevId = activeSearchIdRef.current;
    activeSearchIdRef.current = nextReqId();
    if (prevId > 0) {
      void engineClient.requestCancel(prevId);
    }
    setSearchOpen(false);
    setSearchQuery('');
    setSearchMatches([]);
    setSearchTruncated(false);
    setSearchScannedNoText(false);
    setSearchProgress(null);
    setHighlightsMuted(false);
    setSearching(false);
    setActiveMatchIdx(0);
    lastExecutedSearchRef.current = null;
  }, [nextReqId]);

  const executeDetailedSearch = useCallback(
    async (q: string, caseSensitive: boolean, wholeWord: boolean, autoJump = true) => {
      if (activeSearchIdRef.current > 0) {
        await engineClient.requestCancel(activeSearchIdRef.current);
      }
      const nextId = nextReqId();
      activeSearchIdRef.current = nextId;
      const trimmed = q.trim();
      setSearchMatches([]);
      setSearchTruncated(false);
      setSearchScannedNoText(false);
      setSearchProgress(null);
      setHighlightsMuted(false);
      setActiveMatchIdx(0);
      if (!trimmed) {
        lastExecutedSearchRef.current = null;
        setSearching(false);
        return;
      }
      setSearching(true);
      try {
        const res = await engineClient.pdfSearchDetailed(
          tab.doc_id,
          trimmed,
          caseSensitive,
          wholeWord,
          nextId,
        );
        if (activeSearchIdRef.current !== nextId) return;
        lastExecutedSearchRef.current = { query: trimmed, caseSensitive, wholeWord };
        setSearchMatches(res.matches);
        setSearchTruncated(res.truncated);
        setSearchScannedNoText(Boolean(res.scanned_no_text));
        setActiveMatchIdx(0);
        if (autoJump && res.matches.length > 0) {
          focusSearchMatch(res.matches, 0);
        }
      } catch {
        // Cancelled or failed search ignored cleanly
      } finally {
        if (activeSearchIdRef.current === nextId) {
          setSearching(false);
          setSearchProgress(null);
        }
      }
    },
    [tab.doc_id, nextReqId, focusSearchMatch],
  );

  // Re-run persisted search query once when restoring a tab with an active query
  useEffect(() => {
    if (!isDocReady || restoredSearchTriggeredRef.current) return;
    restoredSearchTriggeredRef.current = true;
    if (searchOpen && searchQuery.trim()) {
      void executeDetailedSearch(searchQuery, searchCaseSensitive, searchWholeWord, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDocReady]);

  const scheduleSearch = useCallback(
    (q: string, caseSensitive: boolean, wholeWord: boolean, immediate = false) => {
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current);
        searchDebounceRef.current = null;
      }
      if (immediate || !q.trim()) {
        void executeDetailedSearch(q, caseSensitive, wholeWord);
        return;
      }
      searchDebounceRef.current = window.setTimeout(() => {
        searchDebounceRef.current = null;
        void executeDetailedSearch(q, caseSensitive, wholeWord);
      }, 180);
    },
    [executeDetailedSearch],
  );

  function stepSearchHit(delta: number) {
    if (searchMatches.length === 0) return;
    const nextIdx = (activeMatchIdx + delta + searchMatches.length) % searchMatches.length;
    focusSearchMatch(searchMatches, nextIdx);
  }

  function handleSearchEnter(shiftKey = false) {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    const last = lastExecutedSearchRef.current;
    const matchesUpToDate =
      last !== null &&
      last.query === trimmed &&
      last.caseSensitive === searchCaseSensitive &&
      last.wholeWord === searchWholeWord;
    if (matchesUpToDate && searchMatches.length > 0) {
      stepSearchHit(shiftKey ? -1 : 1);
    } else {
      scheduleSearch(searchQuery, searchCaseSensitive, searchWholeWord, true);
    }
  }

  const handleExitPresentation = useCallback(() => {
    setPresentationOpen(false);
  }, []);

  const handleInternalLinkClick = useCallback(
    (destPage: number, normY?: number | null) => {
      navigateWithHistory(destPage, normY, true);
    },
    [navigateWithHistory],
  );

  const handleExternalLinkClick = useCallback((uri: string) => {
    void engineClient.openExternalUrl(uri);
  }, []);

  const clearPeekTimers = useCallback(() => {
    if (peekOpenTimerRef.current !== null) {
      window.clearTimeout(peekOpenTimerRef.current);
      peekOpenTimerRef.current = null;
    }
    if (peekCloseTimerRef.current !== null) {
      window.clearTimeout(peekCloseTimerRef.current);
      peekCloseTimerRef.current = null;
    }
  }, []);

  const handleInternalLinkHover = useCallback(
    (
      targetPage: number,
      targetY: number | null,
      clientX: number,
      clientY: number,
      linkLabel?: string | null,
    ) => {
      if (peekCloseTimerRef.current !== null) {
        window.clearTimeout(peekCloseTimerRef.current);
        peekCloseTimerRef.current = null;
      }
      if (peekOpenTimerRef.current !== null) {
        window.clearTimeout(peekOpenTimerRef.current);
      }
      peekOpenTimerRef.current = window.setTimeout(() => {
        peekOpenTimerRef.current = null;
        setLinkPeek({ targetPage, targetY, clientX, clientY, linkLabel: linkLabel ?? null });
      }, 240);
    },
    [],
  );

  const handleInternalLinkLeave = useCallback(() => {
    if (peekOpenTimerRef.current !== null) {
      window.clearTimeout(peekOpenTimerRef.current);
      peekOpenTimerRef.current = null;
    }
    if (peekCloseTimerRef.current !== null) {
      window.clearTimeout(peekCloseTimerRef.current);
    }
    peekCloseTimerRef.current = window.setTimeout(() => {
      peekCloseTimerRef.current = null;
      setLinkPeek(null);
    }, 140);
  }, []);

  const handlePeekCardEnter = useCallback(() => {
    if (peekCloseTimerRef.current !== null) {
      window.clearTimeout(peekCloseTimerRef.current);
      peekCloseTimerRef.current = null;
    }
  }, []);

  const handlePeekCardLeave = useCallback(() => {
    clearPeekTimers();
    setLinkPeek(null);
  }, [clearPeekTimers]);

  // Lazy-load document-wide read-only annotations when user opens the Annotations sidebar tab
  useEffect(() => {
    setDocAnnotations([]);
    setAnnotationsLoaded(false);
    setAnnotationsLoading(false);
  }, [tab.doc_id]);

  useEffect(() => {
    if (!isDocReady || sidebar !== 'annotations' || annotationsLoaded) return;
    let cancelled = false;
    const reqId = nextReqId();
    setAnnotationsLoading(true);
    void engineClient
      .pdfListAllAnnotations(tab.doc_id, reqId)
      .then((list) => {
        if (!cancelled) {
          setDocAnnotations(list);
          setAnnotationsLoaded(true);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setAnnotationsLoading(false);
      });
    return () => {
      cancelled = true;
      void engineClient.requestCancel(reqId);
    };
  }, [isDocReady, sidebar, annotationsLoaded, tab.doc_id, nextReqId]);

  const handlePrintPdf = useCallback(async () => {
    if (!isDocReady || printing) return;
    setOpenToolbarMenu('none');
    setPrinting(true);
    try {
      const res = await engineClient.pdfPrintDocument(tab.doc_id, latestRef.current.currentPage);
      if (res.restricted) {
        showToast(t('pdf_viewer.print_restricted'));
      } else if (res.printed) {
        showToast(t('pdf_viewer.toast_printed', { count: res.pages_printed }));
      }
    } catch {
      showToast(t('pdf_viewer.print_failed'));
    } finally {
      setPrinting(false);
    }
  }, [isDocReady, printing, tab.doc_id, showToast, t]);

  const handleOpenAttachment = useCallback(
    async (index: number) => {
      try {
        const uri = await engineClient.pdfOpenAttachment(tab.doc_id, index);
        if (uri && onOpenUri) {
          onOpenUri(uri);
        }
      } catch {
        showToast(t('pdf_viewer.attachment_error'));
      }
    },
    [tab.doc_id, onOpenUri, showToast, t],
  );

  const handleSaveAttachment = useCallback(
    async (index: number) => {
      try {
        const saved = await engineClient.pdfSaveAttachment(tab.doc_id, index);
        if (saved) {
          showToast(t('pdf_viewer.toast_attachment_saved'));
        }
      } catch {
        showToast(t('pdf_viewer.attachment_error'));
      }
    },
    [tab.doc_id, showToast, t],
  );

  // Keyboard shortcuts (Ctrl+F, Ctrl+G, Ctrl+D, Alt+Left/Right, Ctrl+=/-/0, [/], H/V, Home/End, PageUp/Down, Space, Arrows)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isForeignModalOpen()) return;
      const mod = e.ctrlKey || e.metaKey;
      const lower = e.key.toLowerCase();

      if (mod && lower === 'f') {
        if (!isDocReady) return;
        e.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
        return;
      }

      if (mod && !e.shiftKey && !e.altKey && lower === 'p') {
        if (!isDocReady) return;
        e.preventDefault();
        void handlePrintPdf();
        return;
      }

      if (e.key === 'Escape') {
        if (presentationOpen) {
          setPresentationOpen(false);
          return;
        }
        if (linkPeek) {
          clearPeekTimers();
          setLinkPeek(null);
          return;
        }
        if (propertiesOpen) {
          setPropertiesOpen(false);
          return;
        }
        if (selectionMenu) {
          setSelectionMenu(null);
          return;
        }
        if (gotoOpen) {
          setGotoOpen(false);
          return;
        }
        if (searchOpen) {
          closeSearchAndReset();
          return;
        }
        if (useAppStore.getState().zenMode) {
          setZenMode(false);
          return;
        }
      }

      if (!isDocReady || isEditableTarget(e.target)) return;

      if (mod && lower === 'g') {
        e.preventDefault();
        setGotoOpen((open) => !open);
        return;
      }

      if (mod && lower === 'd') {
        e.preventDefault();
        void addBookmarkForPage(latestRef.current.currentPage);
        return;
      }

      if (e.altKey && !mod && e.key === 'ArrowLeft') {
        e.preventDefault();
        goBack();
        return;
      }

      if (e.altKey && !mod && e.key === 'ArrowRight') {
        e.preventDefault();
        goForward();
        return;
      }

      if (e.key === 'F5' && !mod && !e.altKey) {
        e.preventDefault();
        setPresentationOpen((v) => !v);
        return;
      }

      if (e.key === 'F11' && !mod && !e.altKey) {
        e.preventDefault();
        setZenMode(!useAppStore.getState().zenMode);
        return;
      }

      if (mod && (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd')) {
        e.preventDefault();
        applyZoom(stepPdfZoom(latestRef.current.zoom, 1));
        return;
      }
      if (mod && (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract')) {
        e.preventDefault();
        applyZoom(stepPdfZoom(latestRef.current.zoom, -1));
        return;
      }
      if (mod && (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')) {
        e.preventDefault();
        applyZoom(1.0);
        return;
      }

      if (mod || e.altKey) return;

      const total = info?.page_count ?? 0;

      if (e.key === '[' || e.key === '【' || e.code === 'BracketLeft') {
        e.preventDefault();
        rotateBy(-90);
      } else if (e.key === ']' || e.key === '】' || e.code === 'BracketRight') {
        e.preventDefault();
        rotateBy(90);
      } else if (lower === 'h' || e.code === 'KeyH') {
        e.preventDefault();
        setInteractionMode('hand');
      } else if (lower === 'v' || e.code === 'KeyV') {
        e.preventDefault();
        setInteractionMode('select');
      } else if (lower === 'g' || e.code === 'KeyG') {
        e.preventDefault();
        setReadingGuideOpen((v) => !v);
      } else if (e.key === 'Home' && total > 0) {
        e.preventDefault();
        navigateWithHistory(0);
      } else if (e.key === 'End' && total > 0) {
        e.preventDefault();
        navigateWithHistory(total - 1);
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        if (isContinuousLayout && stageRef.current) {
          stageRef.current.scrollTop += Math.max(200, Math.round(stageRef.current.clientHeight * 0.85));
        } else {
          scrollOrStepPaged(1);
        }
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        if (isContinuousLayout && stageRef.current) {
          stageRef.current.scrollTop -= Math.max(200, Math.round(stageRef.current.clientHeight * 0.85));
        } else {
          scrollOrStepPaged(-1);
        }
      } else if (e.key === 'ArrowRight' && !isContinuousLayout) {
        e.preventDefault();
        stepPage(1);
      } else if (e.key === 'ArrowLeft' && !isContinuousLayout) {
        e.preventDefault();
        stepPage(-1);
      } else if (e.key === ' ' && !e.repeat && !isInteractiveControlTarget(e.target)) {
        e.preventDefault();
        spaceHeldRef.current = true;
        spaceDraggedRef.current = false;
        setSpaceHandActive(true);
      } else if (e.key === ' ' && e.repeat && !isInteractiveControlTarget(e.target)) {
        e.preventDefault();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ' && spaceHeldRef.current) {
        spaceHeldRef.current = false;
        setSpaceHandActive(false);
        if (
          !spaceDraggedRef.current &&
          isDocReady &&
          !isEditableTarget(e.target) &&
          !isInteractiveControlTarget(e.target)
        ) {
          if (isContinuousLayout && stageRef.current) {
            const delta = Math.max(200, Math.round(stageRef.current.clientHeight * 0.85));
            stageRef.current.scrollTop += e.shiftKey ? -delta : delta;
          } else {
            scrollOrStepPaged(e.shiftKey ? -1 : 1);
          }
        }
        spaceDraggedRef.current = false;
      }
    };

    const onBlur = () => {
      if (spaceHeldRef.current) {
        spaceHeldRef.current = false;
        spaceDraggedRef.current = false;
        setSpaceHandActive(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    isDocReady,
    isContinuousLayout,
    searchOpen,
    gotoOpen,
    propertiesOpen,
    presentationOpen,
    selectionMenu,
    linkPeek,
    interactionMode,
    info?.page_count,
    navigateWithHistory,
    goBack,
    goForward,
    addBookmarkForPage,
    stepPage,
    scrollOrStepPaged,
    applyZoom,
    rotateBy,
    clearPeekTimers,
    setZenMode,
    handlePrintPdf,
  ]);

  function handleStagePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    const el = stageRef.current;
    if (!el) return;
    if (e.button === 3) {
      e.preventDefault();
      goBack();
      return;
    }
    if (e.button === 4) {
      e.preventDefault();
      goForward();
      return;
    }
    const isMiddle = e.button === 1;
    const isPrimaryHand = e.button === 0 && effectiveHandMode;
    if (!isMiddle && !isPrimaryHand) return;

    e.preventDefault();
    panDragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startScrollLeft: el.scrollLeft,
      startScrollTop: el.scrollTop,
    };
    setIsDraggingPan(true);
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // jsdom does not implement pointer capture
    }
  }

  function handleStagePointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const el = stageRef.current;
    if (readingGuideOpen && el && Number.isFinite(e.clientY)) {
      const rect = el.getBoundingClientRect();
      const nextY = Math.max(0, Math.min(rect.height || 640, e.clientY - rect.top));
      readingGuideYRef.current = nextY;
      const guideEl = readingGuideOverlayRef.current;
      if (guideEl) {
        guideEl.style.setProperty('--ov-guide-y', `${Math.round(nextY)}px`);
        guideEl.setAttribute('data-center-y', String(Math.round(nextY)));
      }
    }
    const drag = panDragRef.current;
    if (!drag.active || !el) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (spaceHeldRef.current && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
      spaceDraggedRef.current = true;
    }
    el.scrollLeft = drag.startScrollLeft - dx;
    el.scrollTop = drag.startScrollTop - dy;
  }

  function endStagePan(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = panDragRef.current;
    if (!drag.active) return;
    panDragRef.current.active = false;
    setIsDraggingPan(false);
    try {
      stageRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if not captured
    }
  }

  const handleSelectionContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>, pageIndex: number) => {
      const sel = window.getSelection();
      const extracted = extractPdfSelectionText(sel, stageRef.current);
      const selected = (extracted ?? sel?.toString() ?? '').trim();
      if (!selected) return;
      e.preventDefault();
      e.stopPropagation();
      setSelectionMenu({
        x: e.clientX,
        y: e.clientY,
        text: selected,
        pageIndex,
      });
    },
    [],
  );

  const handleStageCopy = useCallback((e: ReactClipboardEvent<HTMLDivElement>) => {
    const sel = window.getSelection();
    const extracted = extractPdfSelectionText(sel, e.currentTarget);
    if (extracted !== null && e.clipboardData) {
      e.preventDefault();
      e.clipboardData.setData('text/plain', extracted);
    }
  }, []);

  async function writeClipboard(text: string, toastKey: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      showToast(t(toastKey));
    } catch {
      // Fallback ignored in restricted environments
    }
  }

  async function handleInstallOnline() {
    setInstalling(true);
    setInstallError(null);
    setReceivedBytes(0);
    try {
      const st = await engineClient.pluginInstall(PDFIUM_PLUGIN_ID, null);
      if (st.installed) {
        await loadInfo();
      } else {
        setInstallError(t('plugin.install_failed'));
      }
    } catch {
      setInstallError(t('plugin.install_failed'));
    } finally {
      setInstalling(false);
    }
  }

  async function handleImportLocal() {
    const uri = await engineClient.pickFileUri();
    if (!uri) return;
    setInstalling(true);
    setInstallError(null);
    try {
      const st = await engineClient.pluginInstall(PDFIUM_PLUGIN_ID, uri);
      if (st.installed) {
        await loadInfo();
      } else {
        setInstallError(t('plugin.install_failed'));
      }
    } catch {
      setInstallError(t('plugin.install_failed'));
    } finally {
      setInstalling(false);
    }
  }

  async function handleUnlockPdf(password: string) {
    setUnlocking(true);
    setPasswordError(null);
    try {
      const unlocked = await engineClient.pdfUnlock(tab.doc_id, password);
      setInfo(unlocked);
      if (unlocked.page_count > 0) {
        setCurrentPage((p) => Math.min(p, unlocked.page_count - 1));
      }
    } catch {
      setPasswordError(t('pdf_viewer.password_incorrect'));
    } finally {
      setUnlocking(false);
    }
  }

  function handleStageScroll() {
    const el = stageRef.current;
    if (!el) return;
    if (selectionMenu) setSelectionMenu(null);
    if (linkPeek) {
      clearPeekTimers();
      setLinkPeek(null);
    }

    const flushViewportBox = () => {
      scrollRafRef.current = null;
      const curEl = stageRef.current;
      if (!curEl) return;
      setViewportBox((prev) =>
        prev.scrollLeft === curEl.scrollLeft && prev.scrollTop === curEl.scrollTop
          ? prev
          : { ...prev, scrollLeft: curEl.scrollLeft, scrollTop: curEl.scrollTop },
      );
    };
    if (typeof window.requestAnimationFrame === 'function') {
      if (scrollRafRef.current === null) {
        scrollRafRef.current = window.requestAnimationFrame(flushViewportBox);
      }
    } else {
      flushViewportBox();
    }

    if (!isContinuousLayout || continuousRowLayout.rowOffsets.length === 0) return;

    const atBottom =
      el.scrollHeight > el.clientHeight && el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    const recentJump = programmaticJumpRef.current;
    if (recentJump && Date.now() - recentJump.ts < 250) {
      if (
        Math.abs(el.scrollTop - recentJump.scrollTop) < 4 ||
        atBottom ||
        (el.scrollTop === 0 && recentJump.scrollTop === 0)
      ) {
        if (recentJump.pageIndex !== currentPage) setCurrentPage(recentJump.pageIndex);
        return;
      }
    }
    programmaticJumpRef.current = null;

    if (atBottom) {
      const lastRow = continuousRowLayout.rows[continuousRowLayout.rows.length - 1];
      const lastFirstPage = lastRow?.[0] ?? 0;
      if (lastFirstPage !== currentPage) setCurrentPage(lastFirstPage);
      return;
    }

    const probeY = Math.max(0, el.scrollTop - STAGE_PAD_PX + (el.clientHeight || viewportBox.height) * 0.35);
    let foundRow = 0;
    for (let r = 0; r < continuousRowLayout.rowOffsets.length; r += 1) {
      if (continuousRowLayout.rowOffsets[r] <= probeY) {
        foundRow = r;
      } else {
        break;
      }
    }
    const firstPageInRow = continuousRowLayout.rows[foundRow]?.[0] ?? 0;
    if (firstPageInRow !== currentPage) setCurrentPage(firstPageInRow);
  }

  function handleFitWidth() {
    const next = computeFitZoom('fit_width');
    if (next !== null) {
      applyZoom(next, undefined, 'fit_width');
    }
  }

  function handleFitPage() {
    const next = computeFitZoom('fit_page');
    if (next !== null) {
      applyZoom(next, undefined, 'fit_page');
    }
  }

  const fitHandlersRef = useRef({
    fitWidth: handleFitWidth,
    fitPage: handleFitPage,
    actualSize: () => applyZoom(1.0),
    fitMode,
  });
  fitHandlersRef.current = {
    fitWidth: handleFitWidth,
    fitPage: handleFitPage,
    actualSize: () => applyZoom(1.0),
    fitMode,
  };

  useEffect(() => {
    return registerViewportFitController(tab.doc_id, {
      fitWidth: () => fitHandlersRef.current.fitWidth(),
      fitPage: () => fitHandlersRef.current.fitPage(),
      actualSize: () => fitHandlersRef.current.actualSize(),
      getActiveMode: () => fitHandlersRef.current.fitMode,
    });
  }, [tab.doc_id]);

  function handleStageDoubleClick(e: ReactMouseEvent<HTMLDivElement>) {
    if (!isDocReady) return;
    const targetEl = e.target instanceof HTMLElement ? e.target : null;
    if (targetEl?.closest('button, a, input, select, textarea')) return;
    if (!effectiveHandMode) {
      if (targetEl?.closest('[data-pdf-span="1"]')) return;
      const sel = window.getSelection()?.toString();
      if (sel && sel.trim().length > 0) return;
    }
    const fitW = computeFitZoom('fit_width') ?? 1.0;
    if (latestRef.current.zoom > fitW * 1.15) {
      applyZoom(fitW, undefined, 'fit_width');
    } else {
      const targetZoom = clampPdfZoom(Math.max(2.0, Number((fitW * 1.5).toFixed(2))));
      applyZoom(targetZoom, { clientX: e.clientX, clientY: e.clientY }, 'custom');
    }
  }

  // Build per-page highlight rect lists with active match distinction
  const highlightsByPage = useMemo(() => {
    const map = new Map<number, PdfSurfaceHighlightRect[]>();
    for (let i = 0; i < searchMatches.length; i += 1) {
      const m = searchMatches[i];
      const active = i === activeMatchIdx;
      let list = map.get(m.page_index);
      if (!list) {
        list = [];
        map.set(m.page_index, list);
      }
      for (const rect of m.rects) {
        list.push({ rect, active });
      }
    }
    return map;
  }, [searchMatches, activeMatchIdx]);

  if (loadError && !info) {
    return (
      <div
        data-testid="pdf-load-error"
        role="alert"
        className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm"
      >
        <p className="text-[var(--ov-danger)]">{loadError}</p>
        <button
          type="button"
          data-testid="pdf-load-retry"
          onClick={() => void loadInfo()}
          className="rounded border border-[var(--ov-border)] bg-[var(--ov-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ov-fg)] hover:border-[var(--ov-fg)]"
        >
          {t('pdf_viewer.load_retry')}
        </button>
      </div>
    );
  }

  if (!info) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-[var(--ov-muted)]">
        {t('pdf_viewer.loading')}
      </div>
    );
  }

  if (!info.plugin_installed) {
    const formattedBytes = new Intl.NumberFormat(i18n.language).format(receivedBytes);
    return (
      <div className="flex flex-1 items-center justify-center overflow-auto p-6">
        <section
          data-testid="pdf-plugin-install-card"
          className="flex w-full max-w-lg flex-col gap-4 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-surface)] p-6"
        >
          <h2 className="text-lg font-semibold text-[var(--ov-fg)]">{t('plugin.pdf_title')}</h2>
          <p className="text-sm text-[var(--ov-muted)]">{t('plugin.pdf_desc')}</p>

          {installing && (
            <div className="rounded border border-[var(--ov-border)] bg-[var(--ov-bg)] p-3 text-xs">
              <div className="font-medium text-[var(--ov-fg)]">{t('plugin.installing')}</div>
              <div className="mt-1 font-mono text-[var(--ov-muted)]">
                {t('plugin.progress_bytes', { received: formattedBytes })}
              </div>
            </div>
          )}

          {installError && (
            <div className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
              {installError}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={installing}
              onClick={() => void handleInstallOnline()}
              className="rounded bg-[var(--ov-accent)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {t('plugin.install_online')}
            </button>
            <button
              type="button"
              disabled={installing}
              onClick={() => void handleImportLocal()}
              className="rounded border border-[var(--ov-border)] bg-[var(--ov-bg)] px-3 py-2 text-sm hover:border-[var(--ov-accent)] disabled:opacity-50"
            >
              {t('plugin.import_local')}
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (info.password_required) {
    return (
      <PdfPasswordGate
        title={info.title || tab.metadata.title}
        submitting={unlocking}
        error={passwordError}
        onUnlock={handleUnlockPdf}
        onClearError={() => setPasswordError(null)}
      />
    );
  }

  const layoutButtons: { id: PdfLayoutMode; key: string }[] = [
    { id: 'continuous', key: 'pdf_viewer.layout_continuous' },
    { id: 'continuous_spread', key: 'pdf_viewer.layout_continuous_spread' },
    { id: 'single', key: 'pdf_viewer.layout_single' },
    { id: 'spread', key: 'pdf_viewer.layout_spread' },
  ];

  const paperToneLabelKey =
    paperTone === 'theme'
      ? 'pdf_viewer.tone_theme'
      : paperTone === 'dark_soft'
        ? 'pdf_viewer.tone_dark_soft'
        : 'pdf_viewer.tone_original';

  const curSpreadRowIdx =
    isSpreadLayout ? findSpreadRowIndex(spreadRows, currentPage) : 0;
  const canStepPrev =
    isSpreadLayout ? curSpreadRowIdx > 0 : currentPage > 0;
  const canStepNext =
    isSpreadLayout
      ? curSpreadRowIdx + 1 < spreadRows.length
      : currentPage + 1 < info.page_count;

  const currentMetric = info.pages[currentPage];
  const currentPageLabel = currentMetric?.label?.trim();
  const hasDistinctLabel =
    Boolean(currentPageLabel) && currentPageLabel !== String(currentPage + 1);
  const readingProgressPct =
    info.page_count > 0
      ? Math.min(100, Math.max(0, Math.round(((currentPage + 1) / info.page_count) * 100)))
      : 0;
  const activeOutlineIdx =
    info.outline.length > 0 ? findActiveOutlineIndex(info.outline, currentPage) : -1;
  const activeChapterTitle =
    activeOutlineIdx >= 0 ? info.outline[activeOutlineIdx]?.title?.trim() ?? null : null;

  const dpr = getDevicePixelRatioSafe();
  const stageContentWidth = Math.max(
    viewportBox.width - STAGE_PAD_PX * 2,
    continuousRowLayout.maxWidth,
  );
  const spreadTotalWidth =
    layout === 'spread'
      ? visibleIndices.reduce((acc, idx, i) => {
          const { outerW } = getPageDisplayBox(idx);
          return acc + outerW + (i > 0 ? PAGE_GAP_PX : 0);
        }, 0)
      : 0;

  return (
    <div
      onCopy={handleStageCopy}
      className="relative flex min-h-0 flex-1 flex-col"
    >
      {/* Rich Search Bar (Streaming Progress + Stop + Mute Highlights + Sidebar Results Link) */}
      {searchOpen && (
        <div className="ov-searchbar">
          <input
            ref={searchInputRef}
            data-testid="pdf-search-input"
            type="search"
            value={searchQuery}
            placeholder={t('pdf_viewer.search_placeholder')}
            onChange={(e) => {
              const q = e.target.value;
              setSearchQuery(q);
              scheduleSearch(q, searchCaseSensitive, searchWholeWord);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSearchEnter(e.shiftKey);
              }
            }}
            className="ov-input"
          />
          <button
            type="button"
            data-testid="pdf-search-case"
            title={t('pdf_viewer.search_case_sensitive')}
            onClick={() => {
              const next = !searchCaseSensitive;
              setSearchCaseSensitive(next);
              if (searchQuery.trim()) {
                scheduleSearch(searchQuery, next, searchWholeWord, true);
              }
            }}
            className={`ov-btn-ghost font-mono text-[11px] ${
              searchCaseSensitive ? 'ov-btn-ghost-active' : ''
            }`}
          >
            Aa
          </button>
          <button
            type="button"
            data-testid="pdf-search-whole"
            title={t('pdf_viewer.search_whole_word')}
            onClick={() => {
              const next = !searchWholeWord;
              setSearchWholeWord(next);
              if (searchQuery.trim()) {
                scheduleSearch(searchQuery, searchCaseSensitive, next, true);
              }
            }}
            className={`ov-btn-ghost font-mono text-[11px] ${
              searchWholeWord ? 'ov-btn-ghost-active' : ''
            }`}
          >
            \b
          </button>
          <span
            data-testid="pdf-search-status"
            className="ov-num font-mono text-[11px] text-[var(--ov-muted)]"
          >
            {searching
              ? searchProgress
                ? t('pdf_viewer.search_progress', {
                    scanned: searchProgress.scanned,
                    total: searchProgress.total,
                    count: searchMatches.length,
                  })
                : t('pdf_viewer.search_searching')
              : searchScannedNoText && searchQuery.trim().length > 0 && searchMatches.length === 0
                ? t('pdf_viewer.search_scanned_no_text')
                : t('pdf_viewer.search_matches', {
                    count: searchMatches.length,
                    current: searchMatches.length > 0 ? activeMatchIdx + 1 : 0,
                  })}
          </span>
          {searching && (
            <button
              type="button"
              data-testid="pdf-search-stop"
              onClick={() => {
                const prevId = activeSearchIdRef.current;
                activeSearchIdRef.current = nextReqId();
                if (prevId > 0) {
                  void engineClient.requestCancel(prevId);
                }
                setSearching(false);
                setSearchProgress(null);
              }}
              className="ov-btn-ghost text-rose-500"
            >
              {t('pdf_viewer.search_stop')}
            </button>
          )}
          <button type="button" onClick={() => stepSearchHit(-1)} className="ov-btn-ghost">
            {t('pdf_viewer.search_prev')}
          </button>
          <button type="button" onClick={() => stepSearchHit(1)} className="ov-btn-ghost">
            {t('pdf_viewer.search_next')}
          </button>
          {searchMatches.length > 0 && (
            <button
              type="button"
              data-testid="pdf-search-mute-highlights"
              onClick={() => setHighlightsMuted((m) => !m)}
              className={`ov-btn-ghost ${highlightsMuted ? 'ov-btn-ghost-active' : ''}`}
            >
              {highlightsMuted
                ? t('pdf_viewer.search_unmute_highlights')
                : t('pdf_viewer.search_mute_highlights')}
            </button>
          )}
          <button
            type="button"
            data-testid="pdf-search-sidebar-btn"
            onClick={() => setSidebarTracked('search')}
            className={`ov-btn-ghost ${sidebar === 'search' ? 'ov-btn-ghost-active' : ''}`}
          >
            {t('pdf_viewer.sidebar_search')}
          </button>
          <button
            type="button"
            onClick={closeSearchAndReset}
            className="ov-btn-ghost"
          >
            {t('pdf_viewer.search_close')}
          </button>
        </div>
      )}

      {/* Main 4-Tab Sidebar + Full-Viewport Canvas */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebar !== 'none' && !zenMode && (
          <PdfSidebarPanel
            docId={tab.doc_id}
            mode={sidebar}
            onModeChange={setSidebarTracked}
            pages={info.pages}
            outline={info.outline}
            currentPage={currentPage}
            rotation={rotation}
            bookmarks={bookmarks}
            annotations={docAnnotations}
            annotationsLoading={annotationsLoading}
            attachments={info.attachments ?? []}
            searchQuery={searchQuery}
            searching={searching}
            searchMatches={searchMatches}
            searchTruncated={searchTruncated}
            searchScannedNoText={searchScannedNoText}
            activeMatchIdx={activeMatchIdx}
            onJumpPage={(pIdx, normY) => navigateWithHistory(pIdx, normY, true)}
            splitActive={splitOpen}
            onJumpSplitPage={(pIdx) => setSplitPage(pIdx)}
            onAddCurrentBookmark={() => void addBookmarkForPage(currentPage)}
            onDeleteBookmark={(id) => void handleDeleteBookmark(id)}
            onClearBookmarks={() => void handleClearBookmarks()}
            onOpenAttachment={onOpenUri ? (idx) => void handleOpenAttachment(idx) : undefined}
            onSaveAttachment={(idx) => void handleSaveAttachment(idx)}
            onSelectSearchMatch={(idx) => focusSearchMatch(searchMatches, idx)}
            onSearchQueryChange={(q) => {
              setSearchQuery(q);
              scheduleSearch(q, searchCaseSensitive, searchWholeWord);
            }}
            onSearchSubmit={() => handleSearchEnter(false)}
          />
        )}

        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {readingGuideOpen && (
            <PdfReadingGuideOverlay
              overlayRef={readingGuideOverlayRef}
              initialY={readingGuideYRef.current}
              bandHeightPx={readingGuideBandPx}
              isDarkSurface={resolvePdfPaperVisual(paperTone, theme).isDarkSurface}
            />
          )}
          <div
            ref={stageRef}
            data-testid="pdf-viewport-stage"
            onScroll={handleStageScroll}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={endStagePan}
            onPointerCancel={endStagePan}
            onDoubleClick={handleStageDoubleClick}
            className={`relative min-h-0 flex-1 overflow-auto bg-[var(--ov-surface)] p-5 ${
              effectiveHandMode
                ? isDraggingPan
                  ? 'cursor-grabbing select-none'
                  : 'cursor-grab select-none'
                : ''
            }`}
          >
          {isContinuousLayout ? (
            <div
              style={{
                position: 'relative',
                height: `${continuousRowLayout.totalHeight}px`,
                minWidth: `${continuousRowLayout.maxWidth}px`,
              }}
            >
              {visibleRowIndices.map((rIdx) => {
                const rowPages = continuousRowLayout.rows[rIdx] ?? [];
                const topPx = continuousRowLayout.rowOffsets[rIdx] ?? 0;
                const rowW = continuousRowLayout.rowWidths[rIdx] ?? 0;
                const rowStartLeft =
                  STAGE_PAD_PX + Math.max(0, (stageContentWidth - rowW) / 2);
                let cursorLeft = rowStartLeft;

                return (
                  <div
                    key={rIdx}
                    data-testid={`pdf-row-${rIdx}`}
                    style={{ position: 'absolute', insetInline: 0, top: `${topPx}px` }}
                    className="flex items-start justify-center gap-4"
                  >
                    {rowPages.map((pIdx) => {
                      const m = info.pages[pIdx];
                      const { fullW, fullH, outerW, trimBox, rotatedTrim } =
                        getPageDisplayBox(pIdx);
                      const pageFullLeft =
                        cursorLeft - (rotatedTrim ? Math.round(rotatedTrim.x * fullW) : 0);
                      const pageFullTop =
                        STAGE_PAD_PX +
                        topPx -
                        (rotatedTrim ? Math.round(rotatedTrim.y * fullH) : 0);
                      cursorLeft += outerW + PAGE_GAP_PX;

                      const viewportCrop = shouldUseCropRendering(m, zoom, rotation, dpr)
                        ? computeNormalizedViewportCrop(
                            { left: pageFullLeft, top: pageFullTop, width: fullW, height: fullH },
                            viewportBox,
                          )
                        : null;
                      const hits = highlightsMuted
                        ? EMPTY_HIGHLIGHTS
                        : (highlightsByPage.get(pIdx) ?? EMPTY_HIGHLIGHTS);

                      return (
                        <PdfPageSurface
                          key={pIdx}
                          docId={tab.doc_id}
                          metric={m}
                          zoom={zoom}
                          rotation={rotation}
                          handMode={effectiveHandMode}
                          paperTone={paperTone}
                          theme={theme}
                          contentBox={trimBox}
                          viewportCrop={viewportCrop}
                          nextReqId={nextReqId}
                          highlights={hits}
                          landingFlashY={
                            landingFlash && landingFlash.pageIndex === pIdx
                              ? landingFlash.normY
                              : null
                          }
                          pageLabel={t('pdf_viewer.page_number', { page: pIdx + 1 })}
                          onSelectionContextMenu={handleSelectionContextMenu}
                          onInternalLinkClick={handleInternalLinkClick}
                          onInternalLinkHover={handleInternalLinkHover}
                          onInternalLinkLeave={handleInternalLinkLeave}
                          onExternalLinkClick={handleExternalLinkClick}
                        />
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              className="flex min-h-full w-max min-w-full items-start justify-center gap-4 pb-8"
              style={
                layout === 'spread' && spreadTotalWidth > 0
                  ? { minWidth: `${spreadTotalWidth}px` }
                  : undefined
              }
            >
              {visibleIndices.map((pIdx, slotIdx) => {
                const m = info.pages[pIdx];
                const { fullW, fullH, outerW, trimBox, rotatedTrim } =
                  getPageDisplayBox(pIdx);
                let pageOuterLeft =
                  STAGE_PAD_PX + Math.max(0, (viewportBox.width - STAGE_PAD_PX * 2 - outerW) / 2);
                if (layout === 'spread') {
                  const rowStart =
                    STAGE_PAD_PX +
                    Math.max(0, (viewportBox.width - STAGE_PAD_PX * 2 - spreadTotalWidth) / 2);
                  const prevW =
                    slotIdx > 0 ? getPageDisplayBox(visibleIndices[0]).outerW + PAGE_GAP_PX : 0;
                  pageOuterLeft = rowStart + prevW;
                }
                const pageFullLeft =
                  pageOuterLeft - (rotatedTrim ? Math.round(rotatedTrim.x * fullW) : 0);
                const pageFullTop =
                  STAGE_PAD_PX - (rotatedTrim ? Math.round(rotatedTrim.y * fullH) : 0);
                const viewportCrop = shouldUseCropRendering(m, zoom, rotation, dpr)
                  ? computeNormalizedViewportCrop(
                      { left: pageFullLeft, top: pageFullTop, width: fullW, height: fullH },
                      viewportBox,
                    )
                  : null;
                const hits = highlightsMuted
                  ? EMPTY_HIGHLIGHTS
                  : (highlightsByPage.get(pIdx) ?? EMPTY_HIGHLIGHTS);
                return (
                  <PdfPageSurface
                    key={pIdx}
                    docId={tab.doc_id}
                    metric={m}
                    zoom={zoom}
                    rotation={rotation}
                    handMode={effectiveHandMode}
                    paperTone={paperTone}
                    theme={theme}
                    contentBox={trimBox}
                    viewportCrop={viewportCrop}
                    nextReqId={nextReqId}
                    highlights={hits}
                    landingFlashY={
                      landingFlash && landingFlash.pageIndex === pIdx
                        ? landingFlash.normY
                        : null
                    }
                    pageLabel={t('pdf_viewer.page_number', { page: pIdx + 1 })}
                    onSelectionContextMenu={handleSelectionContextMenu}
                    onInternalLinkClick={handleInternalLinkClick}
                    onInternalLinkHover={handleInternalLinkHover}
                    onInternalLinkLeave={handleInternalLinkLeave}
                    onExternalLinkClick={handleExternalLinkClick}
                  />
                );
              })}
            </div>
          )}
          </div>
        </div>

        {/* Side-by-Side Comparison Split View */}
        {splitOpen && (
          <PdfSplitPane
            docId={tab.doc_id}
            pages={info.pages}
            pageIndex={splitPage}
            onPageChange={(next) => setSplitPage(next)}
            mainCurrentPage={currentPage}
            onSyncFromMain={() => setSplitPage(currentPage)}
            onJumpMainToSplit={() => navigateWithHistory(splitPage)}
            onClose={() => setSplitOpen(false)}
            rotation={rotation}
            paperTone={paperTone}
            theme={theme}
            contentBox={trimMargins ? (contentBoxes[splitPage] ?? null) : null}
            nextReqId={nextReqId}
            onExternalLinkClick={(uri) => void engineClient.openExternalUrl(uri)}
          />
        )}
      </div>

      {/* Bottom 2px Reading Progress Micro-Indicator (physically separated from top tab strip) */}
      <div
        data-testid="pdf-progress-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={readingProgressPct}
        title={`${readingProgressPct}%`}
        className="h-[2px] w-full shrink-0 bg-[var(--ov-border-subtle)]/40"
      >
        <div
          style={{ width: `${readingProgressPct}%` }}
          className="h-full bg-[var(--ov-log-info)] transition-[width] duration-150"
        />
      </div>

      {/* Immersive Fullscreen Presentation Mode (F5) */}
      {presentationOpen && (
        <PdfPresentationOverlay
          docId={tab.doc_id}
          pages={info.pages}
          pageIndex={currentPage}
          onPageChange={(next) => jumpToPageDirect(next)}
          onExit={handleExitPresentation}
          rotation={rotation}
          paperTone={paperTone}
          theme={theme}
          nextReqId={nextReqId}
          onExternalLinkClick={(uri) => void engineClient.openExternalUrl(uri)}
        />
      )}

      {/* Cross-Reference Hover Preview Card (Sioyek-style Peek / Portal) */}
      <PdfLinkPeekCard
        docId={tab.doc_id}
        peek={linkPeek}
        rotation={rotation}
        paperTone={paperTone}
        theme={theme}
        pageLabel={linkPeek ? info.pages[linkPeek.targetPage]?.label : null}
        onMouseEnter={handlePeekCardEnter}
        onMouseLeave={handlePeekCardLeave}
        onJump={(targetPage, targetY) => {
          clearPeekTimers();
          setLinkPeek(null);
          navigateWithHistory(targetPage, targetY, true);
        }}
        onOpenSplit={(targetPage) => {
          clearPeekTimers();
          setLinkPeek(null);
          setSplitOpen(true);
          setSplitPage(targetPage);
        }}
      />

      {/* Transient Feedback Toast */}
      {toastMessage && (
        <div
          data-testid="pdf-toast"
          role="status"
          className="ov-popover pointer-events-none fixed bottom-10 start-1/2 z-50 -translate-x-1/2 rounded-full px-3 py-1 text-xs font-medium text-[var(--ov-popover-fg)]"
        >
          {toastMessage}
        </div>
      )}

      {/* Selection Right-Click Context Menu */}
      <PdfSelectionContextMenu
        menu={selectionMenu}
        onCopyRaw={(txt) => void writeClipboard(txt, 'pdf_viewer.toast_copied')}
        onCopySmart={(txt) =>
          void writeClipboard(smartJoinPdfSelection(txt), 'pdf_viewer.toast_smart_copied')
        }
        onSearchSelection={(txt) => {
          const clean = smartJoinPdfSelection(txt).replace(/\s+/g, ' ').slice(0, 120);
          setSearchOpen(true);
          setSearchQuery(clean);
          scheduleSearch(clean, searchCaseSensitive, searchWholeWord, true);
          window.setTimeout(() => searchInputRef.current?.focus(), 0);
        }}
        onAddBookmark={(txt, pIdx) => {
          const clean = smartJoinPdfSelection(txt).slice(0, 80);
          void addBookmarkForPage(pIdx, clean);
        }}
        onClose={() => setSelectionMenu(null)}
      />

      {/* GoTo Page Popover (Ctrl+G or clicking page counter; supports Page Labels!) */}
      <PdfGoToPagePopover
        open={gotoOpen}
        currentPage={currentPage}
        pageCount={info.page_count}
        pages={info.pages}
        onJump={(target) => navigateWithHistory(target)}
        onClose={() => setGotoOpen(false)}
      />

      {/* Document Properties Modal */}
      <PdfPropertiesModal
        open={propertiesOpen}
        info={info}
        currentPageMetric={currentMetric}
        fileSizeBytes={tab.metadata.size_bytes}
        onClose={() => setPropertiesOpen(false)}
      />

      {/* Document-Specific Menu Bar Controls (Always-Compact Single-Row ~350px) */}
      <ViewerMenuControls>
        {/* 1. Sidebar Toggle */}
        <button
          type="button"
          data-testid="pdf-sidebar-toggle"
          title={
            sidebar === 'none'
              ? t('pdf_viewer.sidebar_show')
              : t('pdf_viewer.sidebar_none')
          }
          aria-label={
            sidebar === 'none'
              ? t('pdf_viewer.sidebar_show')
              : t('pdf_viewer.sidebar_none')
          }
          onClick={() =>
            setSidebar((s) => (s === 'none' ? lastOpenSidebarRef.current : 'none'))
          }
          className={`ov-btn-ghost shrink-0 ${sidebar !== 'none' ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconSidebar size={13} />
        </button>

        <div className="ov-divider shrink-0" />

        {/* 2. Tool Mode: Select vs Hand Pan */}
        <div className="ov-segmented shrink-0">
          <button
            type="button"
            data-testid="pdf-tool-select"
            title={t('pdf_viewer.tool_select')}
            aria-label={t('pdf_viewer.tool_select')}
            onClick={() => setInteractionMode('select')}
            className={`ov-seg-item ${interactionMode === 'select' ? 'ov-seg-item-active' : ''}`}
          >
            <IconCursorText size={13} />
          </button>
          <button
            type="button"
            data-testid="pdf-tool-hand"
            title={t('pdf_viewer.tool_hand')}
            aria-label={t('pdf_viewer.tool_hand')}
            onClick={() => setInteractionMode('hand')}
            className={`ov-seg-item ${interactionMode === 'hand' ? 'ov-seg-item-active' : ''}`}
          >
            <IconHand size={13} />
          </button>
        </div>

        <div className="ov-divider shrink-0" />

        {/* 3. Zoom Stepper + Unified Fit/Preset Popover */}
        <div ref={zoomMenuWrapRef} className="relative shrink-0">
          <div className="ov-segmented">
            <button
              type="button"
              aria-label={t('pdf_viewer.zoom_out')}
              title={`${t('pdf_viewer.zoom_out')} (Ctrl+-)`}
              onClick={() => applyZoom(stepPdfZoom(zoom, -1))}
              className="ov-seg-item"
            >
              -
            </button>
            <button
              type="button"
              data-testid="pdf-zoom-trigger"
              aria-label={t('pdf_viewer.zoom_presets')}
              aria-expanded={openToolbarMenu === 'zoom'}
              onClick={() =>
                setOpenToolbarMenu((cur) => (cur === 'zoom' ? 'none' : 'zoom'))
              }
              className="ov-seg-item ov-num min-w-14 justify-center gap-0.5 font-mono text-[11px]"
            >
              <span>{t('pdf_viewer.zoom_percent', { zoom: Math.round(zoom * 100) })}</span>
              <span aria-hidden="true" className="text-[9px] text-[var(--ov-fg)] opacity-70">
                ▾
              </span>
            </button>
            <button
              type="button"
              aria-label={t('pdf_viewer.zoom_in')}
              title={`${t('pdf_viewer.zoom_in')} (Ctrl++)`}
              onClick={() => applyZoom(stepPdfZoom(zoom, 1))}
              className="ov-seg-item"
            >
              +
            </button>
          </div>
          {openToolbarMenu === 'zoom' && (
            <div
              data-testid="pdf-zoom-menu"
              role="menu"
              className="absolute end-0 top-full z-40 mt-1 flex w-48 flex-col gap-0.5 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-bg)] p-1 text-xs shadow-xl"
            >
              <button
                type="button"
                data-testid="pdf-fit-width-btn"
                onClick={() => {
                  handleFitWidth();
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  fitMode === 'fit_width' ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                }`}
              >
                <span>{t('pdf_viewer.fit_width')}</span>
                {fitMode === 'fit_width' && <span aria-hidden="true">✓</span>}
              </button>
              <button
                type="button"
                data-testid="pdf-fit-page-btn"
                onClick={() => {
                  handleFitPage();
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  fitMode === 'fit_page' ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                }`}
              >
                <span>{t('pdf_viewer.fit_page')}</span>
                {fitMode === 'fit_page' && <span aria-hidden="true">✓</span>}
              </button>
              <button
                type="button"
                data-testid="pdf-actual-size-btn"
                onClick={() => {
                  applyZoom(1.0);
                  setOpenToolbarMenu('none');
                }}
                className="flex items-center justify-between rounded px-2 py-1.5 text-start text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]"
              >
                <span>{t('pdf_viewer.actual_size')}</span>
                <kbd className="ov-kbd">Ctrl+0</kbd>
              </button>
              <div className="my-0.5 h-px bg-[var(--ov-border-subtle)]" />
              <div className="grid grid-cols-3 gap-0.5 p-0.5">
                {ZOOM_PRESETS.map((preset) => {
                  const pct = Math.round(preset * 100);
                  const active = fitMode === 'custom' && Math.abs(preset - zoom) < 0.005;
                  return (
                    <button
                      key={preset}
                      type="button"
                      data-testid={`pdf-zoom-preset-${pct}`}
                      onClick={() => {
                        applyZoom(preset);
                        setOpenToolbarMenu('none');
                      }}
                      className={`ov-num rounded px-1.5 py-1 text-center font-mono text-[11px] transition-colors ${
                        active
                          ? 'bg-[var(--ov-surface)] font-semibold text-[var(--ov-fg)]'
                          : 'text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]'
                      }`}
                    >
                      {t('pdf_viewer.zoom_percent', { zoom: pct })}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* 3b. Direct One-Click Fit Width <-> Fit Page Button */}
        <button
          type="button"
          data-testid="pdf-quick-fit-btn"
          title={fitMode === 'fit_width' ? t('pdf_viewer.fit_page') : t('pdf_viewer.fit_width')}
          aria-label={
            fitMode === 'fit_width' ? t('pdf_viewer.fit_page') : t('pdf_viewer.fit_width')
          }
          onClick={() => {
            setOpenToolbarMenu('none');
            if (fitMode === 'fit_width') {
              handleFitPage();
            } else {
              handleFitWidth();
            }
          }}
          className={`ov-btn-ghost shrink-0 ${fitMode !== 'custom' ? 'ov-btn-ghost-active' : ''}`}
        >
          {fitMode === 'fit_page' ? <IconFitPage size={13} /> : <IconFitWidth size={13} />}
        </button>

        <div className="ov-divider shrink-0" />

        {/* 4. View & Layout Popover (4 Layouts, Cover Page, Paper Tone, Margin Trim) */}
        <div ref={viewMenuWrapRef} className="relative shrink-0">
          <button
            type="button"
            data-testid="pdf-view-menu-btn"
            aria-expanded={openToolbarMenu === 'view'}
            onClick={() =>
              setOpenToolbarMenu((cur) => (cur === 'view' ? 'none' : 'view'))
            }
            className={`ov-btn-ghost gap-1 ${
              openToolbarMenu === 'view' || trimMargins ? 'ov-btn-ghost-active' : ''
            }`}
          >
            <span>{t('pdf_viewer.view_menu')}</span>
            <span aria-hidden="true" className="text-[9px] text-[var(--ov-muted)]">
              ▾
            </span>
          </button>
          {openToolbarMenu === 'view' && (
            <div
              data-testid="pdf-view-menu"
              role="menu"
              className="absolute end-0 top-full z-40 mt-1 flex w-56 flex-col gap-0.5 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-bg)] p-1.5 text-xs shadow-xl"
            >
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--ov-muted)]">
                {t('pdf_viewer.section_layout')}
              </div>
              {layoutButtons.map((btn) => {
                const active = layout === btn.id;
                return (
                  <button
                    key={btn.id}
                    type="button"
                    data-testid={`pdf-layout-${btn.id}`}
                    onClick={() => {
                      setLayout(btn.id);
                      setOpenToolbarMenu('none');
                    }}
                    className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                      active ? 'bg-[var(--ov-surface)] font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                    }`}
                  >
                    <span>{t(btn.key)}</span>
                    {active && <span aria-hidden="true">✓</span>}
                  </button>
                );
              })}
              {isSpreadLayout && (
                <button
                  type="button"
                  data-testid="pdf-cover-page-toggle"
                  onClick={() => setCoverPage((v) => !v)}
                  className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                    coverPage ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                  }`}
                >
                  <span>{t('pdf_viewer.cover_page')}</span>
                  {coverPage && <span aria-hidden="true">✓</span>}
                </button>
              )}

              <div className="my-1 h-px bg-[var(--ov-border-subtle)]" />
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--ov-muted)]">
                {t('pdf_viewer.section_appearance')}
              </div>
              <button
                type="button"
                data-testid="pdf-paper-tone-btn"
                title={t('pdf_viewer.tone_tooltip')}
                onClick={() => setPaperTone((cur) => nextPaperTone(cur))}
                className="flex items-center justify-between rounded px-2 py-1.5 text-start text-[var(--ov-fg)] hover:bg-[var(--ov-surface-hover)]"
              >
                <span>{t(paperToneLabelKey)}</span>
                <span aria-hidden="true" className="text-[10px] text-[var(--ov-muted)]">
                  ↻
                </span>
              </button>
              <button
                type="button"
                data-testid="pdf-trim-margins-btn"
                title={t('pdf_viewer.trim_margins_tooltip')}
                onClick={() => setTrimMargins((v) => !v)}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  trimMargins ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                }`}
              >
                <span>{t('pdf_viewer.trim_margins')}</span>
                {trimMargins && <span aria-hidden="true">✓</span>}
              </button>
            </div>
          )}
        </div>

        {/* 5. Search Icon Button (Ctrl+F) */}
        <button
          type="button"
          data-testid="pdf-search-toggle"
          title={`${t('pdf_viewer.search_toggle')} (Ctrl+F)`}
          aria-label={t('pdf_viewer.search_toggle')}
          onClick={() => {
            setOpenToolbarMenu('none');
            if (searchOpen) {
              closeSearchAndReset();
            } else {
              setSearchOpen(true);
              window.setTimeout(() => searchInputRef.current?.focus(), 0);
            }
          }}
          className={`ov-btn-ghost shrink-0 ${searchOpen ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconSearch size={13} />
        </button>

        {/* 6. More Tools Popover (Rotate, History, Split, Reading Guide, Presentation, Properties) */}
        <div ref={moreToolsWrapRef} className="relative shrink-0">
          <button
            type="button"
            data-testid="pdf-more-tools-btn"
            title={t('pdf_viewer.more_tools')}
            aria-label={t('pdf_viewer.more_tools')}
            aria-expanded={openToolbarMenu === 'more'}
            onClick={() =>
              setOpenToolbarMenu((cur) => (cur === 'more' ? 'none' : 'more'))
            }
            className={`ov-btn-ghost ${
              openToolbarMenu === 'more' || splitOpen || readingGuideOpen
                ? 'ov-btn-ghost-active'
                : ''
            }`}
          >
            ⋯
          </button>
          {openToolbarMenu === 'more' && (
            <div
              data-testid="pdf-more-tools-menu"
              role="menu"
              className="absolute end-0 top-full z-40 mt-1 flex w-60 flex-col gap-0.5 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-bg)] p-1.5 text-xs shadow-xl"
            >
              {/* Quick icon row: Back / Forward / Rotate CCW / Rotate CW */}
              <div className="flex items-center gap-1 px-0.5 pb-1">
                <button
                  type="button"
                  data-testid="pdf-nav-back"
                  title={t('pdf_viewer.nav_back')}
                  aria-label={t('pdf_viewer.nav_back')}
                  disabled={!canGoBack}
                  onClick={() => {
                    goBack();
                    setOpenToolbarMenu('none');
                  }}
                  className="ov-btn-ghost flex-1 justify-center disabled:opacity-35"
                >
                  <IconChevronLeft size={13} />
                </button>
                <button
                  type="button"
                  data-testid="pdf-nav-forward"
                  title={t('pdf_viewer.nav_forward')}
                  aria-label={t('pdf_viewer.nav_forward')}
                  disabled={!canGoForward}
                  onClick={() => {
                    goForward();
                    setOpenToolbarMenu('none');
                  }}
                  className="ov-btn-ghost flex-1 justify-center disabled:opacity-35"
                >
                  <IconChevronRight size={13} />
                </button>
                <div className="ov-divider" />
                <button
                  type="button"
                  data-testid="pdf-rotate-ccw"
                  title={`${t('pdf_viewer.rotate_ccw')} ([)`}
                  aria-label={t('pdf_viewer.rotate_ccw')}
                  onClick={() => rotateBy(-90)}
                  className="ov-btn-ghost flex-1 justify-center"
                >
                  <IconRotateCcw size={13} />
                </button>
                <button
                  type="button"
                  data-testid="pdf-rotate-cw"
                  title={`${t('pdf_viewer.rotate_cw')} (])`}
                  aria-label={t('pdf_viewer.rotate_cw')}
                  onClick={() => rotateBy(90)}
                  className="ov-btn-ghost flex-1 justify-center"
                >
                  <IconRotateCw size={13} />
                </button>
              </div>

              <div className="my-0.5 h-px bg-[var(--ov-border-subtle)]" />

              <button
                type="button"
                data-testid="pdf-split-toggle"
                onClick={() => {
                  setSplitOpen((prev) => {
                    if (!prev) setSplitPage(currentPage);
                    return !prev;
                  });
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  splitOpen ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <IconSplitPane size={13} />
                  <span>{t('pdf_viewer.split_pane_title')}</span>
                </span>
                {splitOpen && <span aria-hidden="true">✓</span>}
              </button>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="pdf-reading-guide-toggle"
                  onClick={() => setReadingGuideOpen((v) => !v)}
                  className={`flex flex-1 items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                    readingGuideOpen ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <IconReadingGuide size={13} />
                    <span className="truncate">{t('pdf_viewer.reading_guide_tooltip')}</span>
                  </span>
                  <kbd className="ov-kbd">G</kbd>
                </button>
                {readingGuideOpen && (
                  <button
                    type="button"
                    data-testid="pdf-reading-guide-size"
                    title={t('pdf_viewer.reading_guide_size_tooltip')}
                    onClick={() =>
                      setReadingGuideBandPx((cur) => (cur === 44 ? 64 : cur === 64 ? 96 : 44))
                    }
                    className="ov-btn-ghost ov-num shrink-0 px-1.5 font-mono text-[10px]"
                  >
                    {readingGuideBandPx}px
                  </button>
                )}
              </div>

              <button
                type="button"
                data-testid="pdf-presentation-btn"
                onClick={() => {
                  setPresentationOpen(true);
                  setOpenToolbarMenu('none');
                }}
                className="flex items-center justify-between rounded px-2 py-1.5 text-start text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]"
              >
                <span className="flex items-center gap-2">
                  <IconPresentation size={13} />
                  <span>{t('pdf_viewer.presentation_mode')}</span>
                </span>
                <kbd className="ov-kbd">F5</kbd>
              </button>

              <button
                type="button"
                data-testid="pdf-zen-btn"
                onClick={() => {
                  setZenMode(!zenMode);
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  zenMode ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)] hover:text-[var(--ov-fg)]'
                }`}
              >
                <span>{t('pdf_viewer.zen_mode')}</span>
                <kbd className="ov-kbd">F11</kbd>
              </button>

              <div className="my-0.5 h-px bg-[var(--ov-border-subtle)]" />

              <button
                type="button"
                data-testid="pdf-print-btn"
                disabled={printing}
                onClick={() => void handlePrintPdf()}
                className="flex items-center justify-between rounded px-2 py-1.5 text-start text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)] disabled:opacity-45"
              >
                <span>{t('pdf_viewer.print_doc')}</span>
                <kbd className="ov-kbd">Ctrl+P</kbd>
              </button>

              <button
                type="button"
                data-testid="pdf-properties-btn"
                onClick={() => {
                  setPropertiesOpen(true);
                  setOpenToolbarMenu('none');
                }}
                className="flex items-center gap-2 rounded px-2 py-1.5 text-start text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]"
              >
                <IconInfo size={13} />
                <span>{t('pdf_viewer.properties_title')}</span>
              </button>
            </div>
          )}
        </div>
      </ViewerMenuControls>

      {/* Document-Specific Bottom Status Items (Compact Pager ‹ Page X / Y › + Active Badges) */}
      <ViewerStatusItems>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            data-testid="pdf-prev-page-btn"
            title={t('pdf_viewer.prev_page')}
            aria-label={t('pdf_viewer.prev_page')}
            disabled={!canStepPrev}
            onClick={() => stepPage(-1)}
            className="rounded p-0.5 text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)] disabled:opacity-35"
          >
            <IconChevronLeft size={12} />
          </button>
          <button
            type="button"
            data-testid="pdf-page-jump-trigger"
            title={t('pdf_viewer.goto_page_title')}
            onClick={() => setGotoOpen((open) => !open)}
            className="ov-num rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors hover:bg-[var(--ov-surface-hover)]"
          >
            {hasDistinctLabel
              ? `${currentPageLabel} · ${t('pdf_viewer.page_counter', {
                  current: new Intl.NumberFormat(i18n.language).format(currentPage + 1),
                  total: new Intl.NumberFormat(i18n.language).format(info.page_count),
                })}`
              : t('pdf_viewer.page_counter', {
                  current: new Intl.NumberFormat(i18n.language).format(currentPage + 1),
                  total: new Intl.NumberFormat(i18n.language).format(info.page_count),
                })}
          </button>
          <button
            type="button"
            data-testid="pdf-next-page-btn"
            title={t('pdf_viewer.next_page')}
            aria-label={t('pdf_viewer.next_page')}
            disabled={!canStepNext}
            onClick={() => stepPage(1)}
            className="rounded p-0.5 text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)] disabled:opacity-35"
          >
            <IconChevronRight size={12} />
          </button>
        </div>
        {activeChapterTitle && (
          <span
            data-testid="pdf-chapter-breadcrumb"
            title={activeChapterTitle}
            className="max-w-44 truncate text-[11px] text-[var(--ov-muted)]"
          >
            {activeChapterTitle}
          </span>
        )}
        {trimMargins && (
          <span
            data-testid="pdf-trim-badge"
            className="font-mono text-[11px] text-[var(--ov-muted)]"
          >
            {t('pdf_viewer.trim_margins')}
          </span>
        )}
        {rotation !== 0 && (
          <span
            data-testid="pdf-rotation-badge"
            className="ov-num font-mono text-[11px] text-[var(--ov-muted)]"
          >
            {t('pdf_viewer.rotation_deg', { deg: rotation })}
          </span>
        )}
      </ViewerStatusItems>
    </div>
  );
}
