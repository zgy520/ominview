import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type WheelEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { engineClient, rewriteEpubResourceUrls } from '../services/engineClient';
import { IconSidebar, IconTypography } from './Icons';
import { ViewerMenuControls, ViewerStatusItems } from './ShellSlots';
import { getViewerState, useAppStore } from '../store/appStore';
import { registerViewerFlusher } from '../utils/viewerFlush';
import type {
  AnchorCoordinate,
  DocOpenResponse,
  EpubBookInfo,
  EpubChapterContent,
  EpubFontFamily,
  EpubLayoutMode,
  EpubTabViewState,
  EpubTocItem,
  EpubWritingMode,
} from '../types/engine';

const LINE_HEIGHTS = [1.45, 1.75, 2.05] as const;
const MARGIN_VALUES = [20, 40, 68] as const;
const COLUMN_GAP = 48;

interface EpubViewerProps {
  tab: DocOpenResponse;
}

function formatEpubCfi(spineIndex: number, blockIndex: number): string {
  return `epubcfi(/6/${(spineIndex + 1) * 2}!/4/${blockIndex})`;
}

function parsePersistedEpubState(
  raw: Record<string, unknown> | null | undefined,
): EpubTabViewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const spineIndex =
    typeof raw.spineIndex === 'number' && Number.isFinite(raw.spineIndex)
      ? Math.max(0, Math.floor(raw.spineIndex))
      : 0;
  const blockIndex =
    typeof raw.blockIndex === 'number' && Number.isFinite(raw.blockIndex)
      ? Math.max(0, Math.floor(raw.blockIndex))
      : 0;
  const layout: EpubLayoutMode =
    raw.layout === 'scroll' || raw.layout === 'single' || raw.layout === 'spread'
      ? raw.layout
      : 'scroll';
  const writingMode: EpubWritingMode =
    raw.writingMode === 'horizontal' || raw.writingMode === 'vertical'
      ? raw.writingMode
      : 'horizontal';
  const fontSize =
    typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize)
      ? Math.min(28, Math.max(12, Math.round(raw.fontSize)))
      : 17;
  const lineHeight =
    typeof raw.lineHeight === 'number' && Number.isFinite(raw.lineHeight)
      ? raw.lineHeight
      : 1.75;
  const marginLevel =
    typeof raw.marginLevel === 'number' && Number.isFinite(raw.marginLevel)
      ? Math.min(2, Math.max(0, Math.floor(raw.marginLevel)))
      : 1;
  const fontFamily: EpubFontFamily =
    raw.fontFamily === 'serif' || raw.fontFamily === 'sans' ? raw.fontFamily : 'serif';
  const tocOpen = typeof raw.tocOpen === 'boolean' ? raw.tocOpen : true;
  const pageIndex =
    typeof raw.pageIndex === 'number' && Number.isFinite(raw.pageIndex)
      ? Math.max(0, Math.floor(raw.pageIndex))
      : 0;
  return {
    spineIndex,
    blockIndex,
    layout,
    writingMode,
    fontSize,
    lineHeight,
    marginLevel,
    fontFamily,
    tocOpen,
    pageIndex,
  };
}

export function EpubViewer({ tab }: EpubViewerProps) {
  const { t, i18n } = useTranslation('common');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const pendingBlockRef = useRef<number | null>(null);
  const pendingFragmentRef = useRef<string | null>(null);
  const chapterLoadSeqRef = useRef<number>(0);
  const lastWheelFlipRef = useRef<number>(0);
  const ignoreScrollSyncRef = useRef<boolean>(false);
  const ignoreScrollTimerRef = useRef<number | null>(null);
  const initialAnchorRef = useRef<{ docId: number; anchor: AnchorCoordinate | null }>({
    docId: tab.doc_id,
    anchor: tab.last_anchor,
  });
  if (initialAnchorRef.current.docId !== tab.doc_id) {
    initialAnchorRef.current = { docId: tab.doc_id, anchor: tab.last_anchor };
  }

  const savedView =
    getViewerState<EpubTabViewState>(tab.doc_id) ??
    parsePersistedEpubState(tab.view_state);
  const initialAnchorSpine =
    tab.last_anchor?.kind === 'epub_cfi' ? tab.last_anchor.spine_index : 0;

  const [book, setBook] = useState<EpubBookInfo | null>(null);
  const [chapter, setChapter] = useState<EpubChapterContent | null>(null);
  const [spineIndex, setSpineIndex] = useState<number>(
    savedView?.spineIndex ?? initialAnchorSpine,
  );
  const [blockIndex, setBlockIndex] = useState<number>(savedView?.blockIndex ?? 0);
  const [layout, setLayout] = useState<EpubLayoutMode>(savedView?.layout ?? 'scroll');
  const [writingMode, setWritingMode] = useState<EpubWritingMode>(
    savedView?.writingMode ?? 'horizontal',
  );
  const [fontSize, setFontSize] = useState<number>(savedView?.fontSize ?? 17);
  const [lineHeightIdx, setLineHeightIdx] = useState<number>(() => {
    if (!savedView) return 1;
    const idx = LINE_HEIGHTS.findIndex((v) => Math.abs(v - savedView.lineHeight) < 0.05);
    return idx >= 0 ? idx : 1;
  });
  const [marginLevel, setMarginLevel] = useState<number>(savedView?.marginLevel ?? 1);
  const [fontFamily, setFontFamily] = useState<EpubFontFamily>(savedView?.fontFamily ?? 'serif');
  const [tocOpen, setTocOpen] = useState<boolean>(savedView?.tocOpen ?? true);
  const [typographyOpen, setTypographyOpen] = useState<boolean>(false);
  const [pageIndex, setPageIndex] = useState<number>(savedView?.pageIndex ?? 0);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [trackWidth, setTrackWidth] = useState<number | null>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 820, h: 620 });

  const typographyWrapRef = useRef<HTMLDivElement | null>(null);

  const pageIndexRef = useRef<number>(pageIndex);
  pageIndexRef.current = pageIndex;

  const lineHeight = LINE_HEIGHTS[lineHeightIdx] ?? 1.75;
  const padPx = MARGIN_VALUES[marginLevel] ?? 40;
  const isPaginated = layout === 'single' || layout === 'spread';

  const latestRef = useRef({
    spineIndex,
    blockIndex,
    layout,
    writingMode,
    fontSize,
    lineHeight,
    marginLevel,
    fontFamily,
    tocOpen,
    pageIndex,
    ready: false,
  });
  latestRef.current = {
    spineIndex,
    blockIndex,
    layout,
    writingMode,
    fontSize,
    lineHeight,
    marginLevel,
    fontFamily,
    tocOpen,
    pageIndex,
    ready: book !== null && chapter !== null,
  };

  const persistEpubState = useCallback(async () => {
    const s = latestRef.current;
    if (!s.ready) return;
    const docId = tab.doc_id;
    const store = useAppStore.getState();
    const viewSnapshot: EpubTabViewState = {
      spineIndex: s.spineIndex,
      blockIndex: s.blockIndex,
      layout: s.layout,
      writingMode: s.writingMode,
      fontSize: s.fontSize,
      lineHeight: s.lineHeight,
      marginLevel: s.marginLevel,
      fontFamily: s.fontFamily,
      tocOpen: s.tocOpen,
      pageIndex: s.pageIndex,
    };
    store.setViewerState(docId, viewSnapshot as unknown as Record<string, unknown>);
    const anchor: AnchorCoordinate = {
      kind: 'epub_cfi',
      spine_index: s.spineIndex,
      cfi: formatEpubCfi(s.spineIndex, s.blockIndex),
    };
    store.updateTabAnchor(docId, anchor);
    store.updateTabViewState(
      docId,
      viewSnapshot as unknown as Record<string, unknown>,
      s.fontSize / 16,
    );
    await engineClient.docSaveReadingState(
      docId,
      anchor,
      s.fontSize / 16,
      viewSnapshot as unknown as Record<string, unknown>,
    );
  }, [tab.doc_id]);

  // Register flusher & persist reading state and CFI on unmount (switching tabs)
  useEffect(() => {
    const unregister = registerViewerFlusher(tab.doc_id, persistEpubState);
    return () => {
      unregister();
      void persistEpubState();
    };
  }, [tab.doc_id, persistEpubState]);

  // Cleanup scroll-sync suppression timer on unmount
  useEffect(() => {
    return () => {
      if (ignoreScrollTimerRef.current !== null) {
        window.clearTimeout(ignoreScrollTimerRef.current);
        ignoreScrollTimerRef.current = null;
      }
    };
  }, []);

  // Dismiss Aa typography popover on outside click or Escape
  useEffect(() => {
    if (!typographyOpen) return;
    const onPointerDown = (e: globalThis.MouseEvent) => {
      const target = e.target as Node | null;
      if (typographyWrapRef.current && target && !typographyWrapRef.current.contains(target)) {
        setTypographyOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTypographyOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onEsc);
    };
  }, [typographyOpen]);

  // Measure reader stage
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth || 820;
      const h = el.clientHeight || 620;
      setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [tocOpen, layout, writingMode, marginLevel]);

  const loadChapter = useCallback(
    async (targetSpine: number, targetBlock = 0, targetFragment: string | null = null) => {
      const seq = ++chapterLoadSeqRef.current;
      pendingBlockRef.current = targetBlock;
      pendingFragmentRef.current = targetFragment;
      const nextChapter = await engineClient.epubReadChapter(tab.doc_id, targetSpine);
      if (seq !== chapterLoadSeqRef.current) return;
      setSpineIndex(nextChapter.spine_index);
      setBlockIndex(targetBlock);
      setPageIndex(0);
      setChapter(nextChapter);
    },
    [tab.doc_id],
  );

  // Initial load: book metadata + CFI resolution
  useEffect(() => {
    let cancelled = false;
    async function initBook() {
      const info = await engineClient.epubGetBookInfo(tab.doc_id);
      if (cancelled) return;
      setBook(info);

      const curSaved = getViewerState<EpubTabViewState>(tab.doc_id);
      if (!curSaved && info.page_progression === 'rtl') {
        setWritingMode('vertical');
      }

      let startSpine = curSaved?.spineIndex ?? 0;
      let startBlock = curSaved?.blockIndex ?? 0;
      const initialAnchor = initialAnchorRef.current.anchor;
      if (!curSaved && initialAnchor?.kind === 'epub_cfi') {
        const resolved = await engineClient.epubResolveCfi(tab.doc_id, initialAnchor.cfi);
        if (cancelled) return;
        startSpine = resolved.spine_index;
        startBlock = resolved.block_index;
      }
      await loadChapter(startSpine, startBlock);
    }
    void initBook();
    return () => {
      cancelled = true;
    };
  }, [tab.doc_id, loadChapter]);

  const scrollToPage = useCallback(
    (targetPage: number, strideOverride?: number) => {
      const stage = stageRef.current;
      if (ignoreScrollTimerRef.current !== null) {
        window.clearTimeout(ignoreScrollTimerRef.current);
        ignoreScrollTimerRef.current = null;
      }
      ignoreScrollSyncRef.current = true;
      pageIndexRef.current = targetPage;
      setPageIndex(targetPage);
      if (stage) {
        const stride =
          strideOverride ??
          (writingMode === 'horizontal'
            ? Math.max(240, stage.clientWidth || stageSize.w) + COLUMN_GAP
            : Math.max(200, stage.clientWidth || stageSize.w));
        stage.scrollTop = 0;
        stage.scrollLeft = targetPage * stride;
      }
      ignoreScrollTimerRef.current = window.setTimeout(() => {
        ignoreScrollSyncRef.current = false;
        ignoreScrollTimerRef.current = null;
      }, 140);
    },
    [writingMode, stageSize.w],
  );

  // Apply CFI / fragment scroll and compute paginated page counts after chapter renders
  useEffect(() => {
    const stage = stageRef.current;
    const article = contentRef.current;
    if (!chapter || !stage || !article) return;

    const findPendingTarget = (): HTMLElement | null => {
      if (pendingFragmentRef.current) {
        const frag = pendingFragmentRef.current;
        pendingFragmentRef.current = null;
        pendingBlockRef.current = null;
        return article.querySelector<HTMLElement>(`[id="${CSS.escape(frag)}"]`);
      }
      if (pendingBlockRef.current !== null && pendingBlockRef.current > 0) {
        const blk = pendingBlockRef.current;
        pendingBlockRef.current = null;
        return article.querySelector<HTMLElement>(`[data-ov-block="${blk}"]`);
      }
      pendingBlockRef.current = null;
      return null;
    };

    if (isPaginated && writingMode === 'horizontal') {
      stage.scrollTop = 0;
      const innerW = Math.max(240, stage.clientWidth || stageSize.w);
      const pageStride = innerW + COLUMN_GAP;
      const contentW = Math.max(article.scrollWidth || innerW, innerW);
      const count = Math.max(1, Math.ceil((contentW + COLUMN_GAP - 2) / pageStride));
      setTotalPages(count);
      setTrackWidth(count * pageStride - COLUMN_GAP);

      const pendingTarget = findPendingTarget();
      if (pendingTarget) {
        const leftOffset =
          pendingTarget.getBoundingClientRect().left -
          stage.getBoundingClientRect().left +
          stage.scrollLeft;
        const targetPage = Math.max(
          0,
          Math.min(count - 1, Math.floor(Math.max(0, leftOffset) / pageStride)),
        );
        scrollToPage(targetPage, pageStride);
      } else {
        const clampedPage = Math.max(0, Math.min(pageIndexRef.current, count - 1));
        scrollToPage(clampedPage, pageStride);
      }
    } else if (isPaginated) {
      setTrackWidth(null);
      stage.scrollTop = 0;
      const pageStride = Math.max(200, stage.clientWidth || stageSize.w);
      const contentW = Math.max(article.scrollWidth || pageStride, stage.scrollWidth || pageStride);
      const count = Math.max(1, Math.ceil(contentW / pageStride));
      setTotalPages(count);

      const pendingTarget = findPendingTarget();
      if (pendingTarget) {
        const leftOffset =
          pendingTarget.getBoundingClientRect().left -
          stage.getBoundingClientRect().left +
          stage.scrollLeft;
        const targetPage = Math.max(
          0,
          Math.min(count - 1, Math.floor(Math.max(0, leftOffset) / pageStride)),
        );
        scrollToPage(targetPage, pageStride);
      } else {
        const clampedPage = Math.max(0, Math.min(pageIndexRef.current, count - 1));
        scrollToPage(clampedPage, pageStride);
      }
    } else {
      setTrackWidth(null);
      setTotalPages(1);
      const pendingTarget = findPendingTarget();
      if (pendingTarget) {
        pendingTarget.scrollIntoView?.({ block: 'start' });
      } else {
        stage.scrollTop = 0;
        stage.scrollLeft = 0;
      }
    }
  }, [
    chapter,
    layout,
    isPaginated,
    fontSize,
    lineHeight,
    marginLevel,
    writingMode,
    stageSize.w,
    stageSize.h,
    scrollToPage,
  ]);

  // Debounced CFI & full view state save
  useEffect(() => {
    if (!book || !chapter) return;
    const timer = window.setTimeout(() => {
      void persistEpubState();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    tab.doc_id,
    book,
    chapter,
    spineIndex,
    blockIndex,
    layout,
    writingMode,
    fontSize,
    lineHeight,
    marginLevel,
    fontFamily,
    tocOpen,
    pageIndex,
    persistEpubState,
  ]);

  const stepPageOrChapter = useCallback(
    (delta: number) => {
      if (!chapter) return;
      if (layout === 'single' || layout === 'spread') {
        const nextPage = pageIndexRef.current + delta;
        if (nextPage >= 0 && nextPage < totalPages) {
          scrollToPage(nextPage);
          return;
        }
        if (delta > 0 && chapter.next_index !== null) {
          void loadChapter(chapter.next_index, 0);
        } else if (delta < 0 && chapter.prev_index !== null) {
          void loadChapter(chapter.prev_index, 0);
        }
        return;
      }
      if (delta > 0 && chapter.next_index !== null) {
        void loadChapter(chapter.next_index, 0);
      } else if (delta < 0 && chapter.prev_index !== null) {
        void loadChapter(chapter.prev_index, 0);
      }
    },
    [chapter, layout, totalPages, loadChapter, scrollToPage],
  );

  function handleLayoutChange(nextLayout: EpubLayoutMode) {
    if (nextLayout === layout) return;
    if (stageRef.current) {
      stageRef.current.scrollTop = 0;
      stageRef.current.scrollLeft = 0;
    }
    pendingBlockRef.current = blockIndex > 0 ? blockIndex : null;
    setLayout(nextLayout);
  }

  // Keyboard shortcuts for reading navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        stepPageOrChapter(writingMode === 'vertical' ? -1 : 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        stepPageOrChapter(writingMode === 'vertical' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stepPageOrChapter, writingMode]);

  function handleStageScroll() {
    const stage = stageRef.current;
    const article = contentRef.current;
    if (!stage || !article || !chapter) return;

    if (isPaginated && writingMode === 'horizontal') {
      if (stage.scrollTop !== 0) {
        stage.scrollTop = 0;
      }
      if (!ignoreScrollSyncRef.current) {
        const innerW = Math.max(240, stage.clientWidth || stageSize.w);
        const pageStride = innerW + COLUMN_GAP;
        const snapped = Math.max(
          0,
          Math.min(totalPages - 1, Math.round(stage.scrollLeft / pageStride)),
        );
        if (snapped !== pageIndexRef.current) {
          pageIndexRef.current = snapped;
          setPageIndex(snapped);
        }
      }
    }

    const blocks = Array.from(article.querySelectorAll<HTMLElement>('[data-ov-block]'));
    if (blocks.length === 0) return;

    const stageRect = stage.getBoundingClientRect();
    for (const el of blocks) {
      const rect = el.getBoundingClientRect();
      const visibleInFlow =
        writingMode === 'vertical'
          ? rect.right >= stageRect.left
          : isPaginated
            ? rect.right > stageRect.left + 2 &&
              rect.left < stageRect.right - 2 &&
              rect.bottom > stageRect.top
            : rect.bottom >= stageRect.top;
      if (visibleInFlow) {
        const parsed = Number(el.getAttribute('data-ov-block'));
        if (!Number.isNaN(parsed) && parsed !== blockIndex) {
          setBlockIndex(parsed);
        }
        break;
      }
    }
  }

  function handleWheelPageTurn(e: WheelEvent<HTMLDivElement>) {
    if (!isPaginated || writingMode !== 'horizontal') return;
    // Let horizontal touchpad gestures scroll naturally
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const now = Date.now();
    if (now - lastWheelFlipRef.current < 160) return;
    if (e.deltaY > 12) {
      lastWheelFlipRef.current = now;
      stepPageOrChapter(1);
    } else if (e.deltaY < -12) {
      lastWheelFlipRef.current = now;
      stepPageOrChapter(-1);
    }
  }

  function handleContentClick(e: MouseEvent<HTMLElement>) {
    const anchorEl = (e.target as HTMLElement | null)?.closest('a');
    if (!anchorEl || !book) return;
    const href = anchorEl.getAttribute('href') ?? '';
    if (!href.startsWith('#ov-epub-link:')) {
      return;
    }
    e.preventDefault();
    const targetRaw = href.slice('#ov-epub-link:'.length);
    const [pathPart, fragPart] = targetRaw.split('#');
    const targetSpine = book.spine.findIndex(
      (s) => s.href.toLowerCase() === pathPart.toLowerCase(),
    );
    if (targetSpine >= 0) {
      void loadChapter(targetSpine, 0, fragPart ?? null);
    }
  }

  function handleTocClick(item: EpubTocItem) {
    void loadChapter(item.spine_index, 0, item.fragment);
  }

  const processedHtml = useMemo(() => {
    if (!chapter) return '';
    return rewriteEpubResourceUrls(chapter.html, tab.doc_id);
  }, [chapter, tab.doc_id]);

  const fontStack =
    fontFamily === 'serif'
      ? 'Georgia, "Noto Serif CJK SC", "Songti SC", "SimSun", serif'
      : 'system-ui, "Microsoft YaHei UI", "PingFang SC", sans-serif';

  const layoutOptions: { id: EpubLayoutMode; key: string }[] = [
    { id: 'scroll', key: 'epub_viewer.layout_scroll' },
    { id: 'single', key: 'epub_viewer.layout_single' },
    { id: 'spread', key: 'epub_viewer.layout_spread' },
  ];

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Main TOC Sidebar + Full-Viewport Reading Stage */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {tocOpen && book && (
          <aside
            data-testid="epub-toc-sidebar"
            className="w-60 shrink-0 overflow-auto border-e border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-3 text-xs"
          >
            <div className="mb-2 border-b border-[var(--ov-border-subtle)] pb-2">
              <div className="font-medium text-[var(--ov-fg)]">
                {book.title || tab.metadata.title}
              </div>
              {book.author && <div className="mt-0.5 text-[var(--ov-muted)]">{book.author}</div>}
            </div>
            <div className="mb-1.5 text-[11px] font-medium text-[var(--ov-muted)]">
              {t('epub_viewer.toc_heading')}
            </div>
            <ul className="flex flex-col gap-0.5">
              {book.toc.map((item, idx) => {
                const active = item.spine_index === spineIndex;
                return (
                  <li key={`${item.spine_index}-${idx}`}>
                    <button
                      type="button"
                      onClick={() => handleTocClick(item)}
                      style={{ paddingInlineStart: `${Math.max(0, item.level - 1) * 12 + 8}px` }}
                      className={`w-full rounded py-1 pe-2 text-start transition-colors hover:bg-[var(--ov-surface)] ${
                        active
                          ? 'bg-[var(--ov-surface)] font-medium text-[var(--ov-fg)]'
                          : 'text-[var(--ov-muted)] hover:text-[var(--ov-fg)]'
                      }`}
                    >
                      {item.title}
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>
        )}

        <div
          className="flex min-h-0 flex-1 overflow-hidden"
          style={
            isPaginated
              ? {
                  paddingBlock: `${Math.min(padPx, 28)}px`,
                  paddingInline: `${padPx}px`,
                }
              : undefined
          }
        >
          <div
            ref={stageRef}
            data-testid="epub-reading-stage"
            onScroll={handleStageScroll}
            onWheel={handleWheelPageTurn}
            className={`min-h-0 flex-1 ${
              isPaginated
                ? 'overflow-x-auto overflow-y-hidden'
                : writingMode === 'vertical'
                  ? 'overflow-x-auto overflow-y-hidden'
                  : 'overflow-y-auto overflow-x-hidden'
            }`}
          >
            {!chapter ? (
              <div className="flex h-full items-center justify-center text-sm text-[var(--ov-muted)]">
                {t('epub_viewer.loading')}
              </div>
            ) : isPaginated && writingMode === 'horizontal' ? (
              <div
                data-testid="epub-paginated-track"
                className="shrink-0"
                style={{
                  minWidth: trackWidth ? `${trackWidth}px` : undefined,
                  height: `${Math.max(240, stageSize.h)}px`,
                }}
              >
                <article
                  ref={contentRef}
                  data-testid="epub-chapter-article"
                  onClick={handleContentClick}
                  className="ov-epub-content ov-epub-paginated"
                  style={
                    {
                      fontSize: `${fontSize}px`,
                      lineHeight: `${lineHeight}`,
                      fontFamily: fontStack,
                      padding: 0,
                      width: `${Math.max(280, stageSize.w)}px`,
                      height: `${Math.max(240, stageSize.h)}px`,
                      maxHeight: `${Math.max(240, stageSize.h)}px`,
                      boxSizing: 'border-box',
                      columnCount: layout === 'spread' ? 2 : 1,
                      columnGap: `${COLUMN_GAP}px`,
                      columnFill: 'auto',
                      '--ov-page-h': `${Math.max(240, stageSize.h)}px`,
                    } as CSSProperties & Record<string, string | number>
                  }
                  dangerouslySetInnerHTML={{ __html: processedHtml }}
                />
              </div>
            ) : (
              <article
                ref={contentRef}
                data-testid="epub-chapter-article"
                onClick={handleContentClick}
                className={`ov-epub-content ${
                  writingMode === 'vertical' ? 'ov-epub-vertical' : ''
                } ${!isPaginated && writingMode === 'horizontal' ? 'mx-auto max-w-3xl pb-6' : ''}`}
                style={{
                  fontSize: `${fontSize}px`,
                  lineHeight: `${lineHeight}`,
                  fontFamily: fontStack,
                  padding: isPaginated ? 0 : `${padPx}px`,
                  ...(writingMode === 'vertical'
                    ? { height: '100%', boxSizing: 'border-box' }
                    : undefined),
                }}
                dangerouslySetInnerHTML={{ __html: processedHtml }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Document-Specific Menu Bar Controls */}
      <ViewerMenuControls>
        <button
          type="button"
          onClick={() => setTocOpen((o) => !o)}
          className={`ov-btn-ghost ${tocOpen ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconSidebar size={13} />
          <span>{t('epub_viewer.toc_toggle')}</span>
        </button>

        <div className="ov-divider" />

        <button
          type="button"
          disabled={!chapter || chapter.prev_index === null}
          onClick={() => chapter?.prev_index !== null && chapter && void loadChapter(chapter.prev_index, 0)}
          className="ov-btn-ghost"
        >
          {t('epub_viewer.prev_chapter')}
        </button>
        <button
          type="button"
          disabled={!chapter || chapter.next_index === null}
          onClick={() => chapter?.next_index !== null && chapter && void loadChapter(chapter.next_index, 0)}
          className="ov-btn-ghost"
        >
          {t('epub_viewer.next_chapter')}
        </button>

        {isPaginated && (
          <>
            <div className="ov-divider" />
            <div className="ov-segmented">
              <button
                type="button"
                onClick={() => stepPageOrChapter(-1)}
                className="ov-seg-item"
              >
                {t('epub_viewer.prev_page')}
              </button>
              <span className="ov-num px-1.5 font-mono text-[11px] text-[var(--ov-muted)]">
                {t('epub_viewer.page_indicator', {
                  current: pageIndex + 1,
                  total: totalPages,
                })}
              </span>
              <button
                type="button"
                onClick={() => stepPageOrChapter(1)}
                className="ov-seg-item"
              >
                {t('epub_viewer.next_page')}
              </button>
            </div>
          </>
        )}

        <div className="ov-divider" />

        <div className="ov-segmented">
          {layoutOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => handleLayoutChange(opt.id)}
              className={`ov-seg-item ${layout === opt.id ? 'ov-seg-item-active' : ''}`}
            >
              {t(opt.key)}
            </button>
          ))}
        </div>

        {writingMode === 'vertical' && (
          <button
            type="button"
            onClick={() => setWritingMode('horizontal')}
            className="ov-btn-ghost ov-btn-ghost-active"
          >
            {t('epub_viewer.writing_vertical')}
          </button>
        )}

        <div className="ov-divider" />

        <div ref={typographyWrapRef} className="relative">
          <button
            type="button"
            aria-label={t('epub_viewer.typography_toggle')}
            onClick={() => setTypographyOpen((o) => !o)}
            className={`ov-btn-ghost ${typographyOpen ? 'ov-btn-ghost-active' : ''}`}
          >
            <IconTypography size={13} />
            <span>{t('epub_viewer.typography_toggle')}</span>
          </button>

          {typographyOpen && (
            <div
              data-testid="epub-typography-popover"
              className="ov-popover absolute end-0 top-full z-40 mt-1.5 flex w-64 flex-col gap-2.5 rounded-xl p-3 text-xs text-[var(--ov-popover-fg)]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ov-muted)]">{t('epub_viewer.typography_toggle')}</span>
                <div className="ov-segmented">
                  <button
                    type="button"
                    aria-label={t('epub_viewer.font_smaller')}
                    onClick={() => setFontSize((s) => Math.max(12, s - 1))}
                    className="ov-seg-item text-[var(--ov-fg)]"
                  >
                    A-
                  </button>
                  <span className="ov-num px-2 font-mono text-[11px]">{fontSize}</span>
                  <button
                    type="button"
                    aria-label={t('epub_viewer.font_larger')}
                    onClick={() => setFontSize((s) => Math.min(30, s + 1))}
                    className="ov-seg-item text-[var(--ov-fg)]"
                  >
                    A+
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--ov-border-subtle)] pt-2">
                <button
                  type="button"
                  onClick={() => setLineHeightIdx((i) => (i + 1) % LINE_HEIGHTS.length)}
                  className="rounded-md border border-[var(--ov-border)] bg-[var(--ov-surface)] px-2 py-1.5 text-center transition-colors hover:bg-[var(--ov-popover-hover)]"
                >
                  {t('epub_viewer.line_height')} · {lineHeight}
                </button>
                <button
                  type="button"
                  onClick={() => setMarginLevel((m) => (m + 1) % MARGIN_VALUES.length)}
                  className="rounded-md border border-[var(--ov-border)] bg-[var(--ov-surface)] px-2 py-1.5 text-center transition-colors hover:bg-[var(--ov-popover-hover)]"
                >
                  {t('epub_viewer.margin')} · {padPx}px
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setFontFamily((f) => (f === 'serif' ? 'sans' : 'serif'))}
                  className="rounded-md border border-[var(--ov-border)] bg-[var(--ov-surface)] px-2 py-1.5 text-center transition-colors hover:bg-[var(--ov-popover-hover)]"
                >
                  {fontFamily === 'serif' ? t('epub_viewer.font_serif') : t('epub_viewer.font_sans')}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setWritingMode((w) => (w === 'horizontal' ? 'vertical' : 'horizontal'))
                  }
                  className={`rounded-md border px-2 py-1.5 text-center transition-colors ${
                    writingMode === 'vertical'
                      ? 'border-[var(--ov-fg)] bg-[var(--ov-accent-soft)] text-[var(--ov-popover-fg)]'
                      : 'border-[var(--ov-border)] bg-[var(--ov-surface)] hover:bg-[var(--ov-popover-hover)]'
                  }`}
                >
                  {writingMode === 'vertical'
                    ? t('epub_viewer.writing_vertical')
                    : t('epub_viewer.writing_horizontal')}
                </button>
              </div>
            </div>
          )}
        </div>
      </ViewerMenuControls>

      {/* Document-Specific Bottom Status Items */}
      <ViewerStatusItems>
        {book && (
          <span className="ov-num font-mono text-[11px]">
            {t('epub_viewer.chapter_progress', {
              current: new Intl.NumberFormat(i18n.language).format(spineIndex + 1),
              total: new Intl.NumberFormat(i18n.language).format(book.spine_count),
            })}
          </span>
        )}
      </ViewerStatusItems>
    </div>
  );
}
