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
import {
  engineClient,
  nextEngineRequestId,
  rewriteEpubResourceUrls,
} from '../services/engineClient';
import {
  IconChevronLeft,
  IconChevronRight,
  IconInfo,
  IconPrint,
  IconSearch,
  IconTypography,
} from './Icons';
import { ViewerMenuControls, ViewerStatusItems } from './ShellSlots';
import { applyEpubThemeContrastGuard } from './epub/epubContrast';
import {
  EpubFootnotePopover,
  rectOfElement,
  type EpubFootnoteData,
} from './epub/EpubFootnotePopover';
import { EpubImageLightbox, type EpubLightboxMedia } from './epub/EpubImageLightbox';
import { EpubPropertiesModal } from './epub/EpubPropertiesModal';
import { EpubSearchBar } from './epub/EpubSearchBar';
import { EpubSplitPane } from './epub/EpubSplitPane';
import { applyEpubSearchMarks, unwrapEpubSearchMarks } from './epub/epubSearchHighlight';
import { scheduleEpubOrphanTightening } from './epub/epubOrphanTighten';
import {
  EpubSelectionMenu,
  type EpubSelectionMenuState,
} from './epub/EpubSelectionMenu';
import { EpubTocSidebar } from './epub/EpubTocSidebar';
import { EpubTypographyPopover } from './epub/EpubTypographyPopover';
import {
  captureVisibleBlockIndex,
  captureVerticalLineAnchor,
  COLUMN_GAP,
  computeBookProgressPercent,
  computeFontStack,
  computeMeasureMaxWidth,
  computePaginatedColumnHeight,
  DEFAULT_EPUB_FONT_SIZE,
  formatEpubCfi,
  LINE_HEIGHTS,
  MARGIN_VALUES,
  parsePersistedEpubState,
  resolvePageFromScrollLeft,
  resolvePageScrollLeft,
  resolveVerticalAnchorDistance,
  type VerticalLineAnchor,
} from './epub/epubPagination';
import { useEpubNavigationHistory } from './epub/useEpubNavigationHistory';
import { formatInteger, formatPercent } from './epub/epubFormat';
import { findNoteReference, findPopupFootnoteContainer } from './epub/epubFootnotes';
import { wrapEpubChapterHtml } from './epub/epubRoot';
import { reconcileSavedWritingMode, resolveBookLayout } from './epub/epubWritingMode';
import { EPUB_TYPOGRAPHY_VERSION } from '../types/epub';
import { getViewerState, useAppStore } from '../store/appStore';
import { printReaderArticle } from '../utils/readerPrint';
import { registerViewerFlusher } from '../utils/viewerFlush';
import type {
  AnchorCoordinate,
  DocBookmarkItem,
  DocOpenResponse,
  EpubBookInfo,
  EpubChapterAnchorItem,
  EpubChapterContent,
  EpubFontFamily,
  EpubFontWeight,
  EpubFootnoteDisplay,
  EpubLayoutMode,
  EpubMeasureWidth,
  EpubParagraphSpacing,
  EpubSearchHit,
  EpubSidebarTab,
  EpubStyleMode,
  EpubTabViewState,
  EpubTextAlign,
  EpubTextDirection,
  EpubTocItem,
  EpubVerticalStepMode,
  EpubWritingMode,
  EpubWritingModeSource,
} from '../types/engine';

interface EpubViewerProps {
  tab: DocOpenResponse;
}

/** Grace period for moving the pointer from a reference onto its hover pop-up. */
const FOOTNOTE_HOVER_CLOSE_MS = 280;
/** Scroll events this soon after a pop-up opens come from bringing its reference into view. */
const FOOTNOTE_SCROLL_GRACE_MS = 400;

function isFootnoteAnchor(anchorEl: HTMLAnchorElement, href: string): boolean {
  const epubType = anchorEl.getAttribute('epub:type') ?? '';
  if (epubType.split(/\s+/).some((t) => t === 'noteref')) {
    return true;
  }
  const role = anchorEl.getAttribute('role') ?? '';
  if (role === 'doc-noteref') {
    return true;
  }
  const frag = href.includes('#') ? href.slice(href.lastIndexOf('#') + 1).toLowerCase() : '';
  if (!frag) return false;
  if (anchorEl.closest('sup') !== null) {
    return true;
  }
  return /^(fn|note|footnote|endnote)[-_:\d]/i.test(frag);
}

function extractFootnoteHtml(root: ParentNode, fragment: string): string | null {
  const target = root.querySelector(`[id="${CSS.escape(fragment)}"]`);
  if (!target) return null;
  const semanticContainer = target.closest(
    'aside, [epub\\:type~="footnote"], [epub\\:type~="endnote"], [role="doc-footnote"], li, dd',
  );
  if (semanticContainer) {
    const html = semanticContainer.innerHTML?.trim();
    if (html) return html;
  }
  const parent = target.parentElement;
  // Never fall back to a root wrapper or the article: that would show the whole chapter.
  const usableParent = parent && !parent.matches('ov-body, ov-html, article') ? parent : null;
  const blockFallback =
    target.closest('p, div.footnote, div.note, section, figure') ?? usableParent ?? target;
  if (blockFallback.innerHTML?.trim()) {
    return blockFallback.innerHTML;
  }
  return blockFallback.textContent?.trim() ? blockFallback.textContent : null;
}

function isXrefAnchor(anchorEl: HTMLAnchorElement, href: string): boolean {
  if (isFootnoteAnchor(anchorEl, href)) return false;
  if (anchorEl.getAttribute('data-type') === 'xref' || anchorEl.classList.contains('xref')) {
    return true;
  }
  const frag = href.includes('#') ? href.slice(href.lastIndexOf('#') + 1) : '';
  if (!frag) return false;
  return /^(fig|figure|tbl|table|tab|ex|exercise|sol|solution|ch|chap|chapter|sec|app|appendix|lst|listing|eq|equation)[-_:\d]/i.test(
    frag,
  );
}

function extractXrefPeekHtml(root: ParentNode, fragment: string): string | null {
  const target = root.querySelector(`[id="${CSS.escape(fragment)}"]`);
  if (!target) return null;
  const richTarget = target.closest('figure, .ov-epub-table-wrap, table, aside, pre');
  if (richTarget) {
    return richTarget.outerHTML;
  }
  const section = target.closest('section, div.figure, div.table, p, li, dd');
  if (section) {
    const html = section.outerHTML;
    if (html.length <= 4000) return html;
    return section.innerHTML.slice(0, 3500);
  }
  const fragBlock = target.nextElementSibling;
  if (fragBlock && (target.textContent?.trim().length ?? 0) < 40) {
    return `${target.outerHTML}${fragBlock.outerHTML}`;
  }
  return target.outerHTML;
}

function extractCodeLanguage(pre: HTMLElement): string | null {
  const code = pre.querySelector('code');
  const candidates = [
    pre.getAttribute('data-code-language'),
    pre.getAttribute('data-lang'),
    code?.getAttribute('data-code-language'),
    code?.getAttribute('data-lang'),
  ];
  for (const cand of candidates) {
    const trimmed = cand?.trim();
    if (trimmed) return trimmed;
  }
  const classList = `${pre.className} ${code?.className ?? ''}`;
  const m = classList.match(/\b(?:language|lang)-([a-z0-9_+#.-]+)/i);
  return m ? m[1] : null;
}

function extractChapterAnchors(article: HTMLElement): EpubChapterAnchorItem[] {
  const out: EpubChapterAnchorItem[] = [];
  let idx = 0;
  for (const el of Array.from(article.querySelectorAll<HTMLElement>('figure, table'))) {
    if (el.tagName.toUpperCase() === 'TABLE' && el.closest('table') !== el) continue;
    const isFig = el.tagName.toUpperCase() === 'FIGURE';
    const caption = el.querySelector(isFig ? 'figcaption' : 'caption')?.textContent?.trim();
    const alt = isFig ? el.querySelector('img')?.getAttribute('alt')?.trim() : undefined;
    const rawLabel = caption || alt || el.textContent?.trim().slice(0, 48) || '';
    if (!rawLabel) continue;
    const blockEl = el.hasAttribute('data-ov-block') ? el : el.closest('[data-ov-block]');
    const blockIdx = Number(blockEl?.getAttribute('data-ov-block') ?? '0');
    out.push({
      id: el.id || `anc-${idx}`,
      label: rawLabel.replace(/\s+/g, ' ').slice(0, 72),
      kind: isFig ? 'figure' : 'table',
      blockIndex: Number.isNaN(blockIdx) ? 0 : blockIdx,
    });
    idx += 1;
    if (out.length >= 120) break;
  }
  return out;
}

function resolveSelectionBlockAndOffset(
  article: HTMLElement,
  range: Range,
): { blockIndex: number; charOffset: number } {
  const startNode = range.startContainer;
  const el = startNode.nodeType === 1 ? (startNode as Element) : startNode.parentElement;
  const blockEl = el?.closest('[data-ov-block]');
  if (!blockEl || !article.contains(blockEl)) {
    return { blockIndex: 0, charOffset: 0 };
  }
  const parsed = Number(blockEl.getAttribute('data-ov-block'));
  const blockIndex = Number.isNaN(parsed) ? 0 : parsed;
  try {
    const preRange = document.createRange();
    preRange.selectNodeContents(blockEl);
    preRange.setEnd(range.startContainer, range.startOffset);
    return { blockIndex, charOffset: preRange.toString().length };
  } catch {
    return { blockIndex, charOffset: 0 };
  }
}

export function EpubViewer({ tab }: EpubViewerProps) {
  const { t, i18n } = useTranslation('common');
  const tocSide = useAppStore((s) => s.tocSide);
  const theme = useAppStore((s) => s.theme);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const tocToggleRef = useRef<HTMLButtonElement | null>(null);
  const tocPanelRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pendingBlockRef = useRef<number | null>(null);
  const pendingFragmentRef = useRef<string | null>(null);
  const pendingPageEdgeRef = useRef<'start' | 'end' | null>(null);
  // Spine the pending block/fragment/page-edge intents belong to; a re-layout of the
  // outgoing chapter (asset load, resize) must not consume them mid-load.
  const pendingTargetSpineRef = useRef<number | null>(null);
  const pendingSearchTargetRef = useRef<{
    spineIndex: number;
    blockIndex: number;
    occurrenceInBlock: number;
  } | null>(null);
  const chapterLoadSeqRef = useRef<number>(0);
  const searchReqIdRef = useRef<number>(0);
  const lastWheelFlipRef = useRef<number>(0);
  const ignoreScrollSyncRef = useRef<boolean>(false);
  const ignoreScrollTimerRef = useRef<number | null>(null);
  const expectedScrollRef = useRef<{ left: number; top: number } | null>(null);
  const scrollSnapTimerRef = useRef<number | null>(null);
  const initialMetaRef = useRef<{
    docId: number;
    anchor: AnchorCoordinate | null;
    viewState: Record<string, unknown> | null;
  }>({
    docId: tab.doc_id,
    anchor: tab.last_anchor,
    viewState: tab.view_state ?? null,
  });
  if (initialMetaRef.current.docId !== tab.doc_id) {
    initialMetaRef.current = {
      docId: tab.doc_id,
      anchor: tab.last_anchor,
      viewState: tab.view_state ?? null,
    };
  }

  const savedView =
    getViewerState<EpubTabViewState>(tab.doc_id) ??
    parsePersistedEpubState(tab.view_state);
  const initialAnchorSpine =
    tab.last_anchor?.kind === 'epub_cfi' ? tab.last_anchor.spine_index : 0;

  const [book, setBook] = useState<EpubBookInfo | null>(null);
  const [chapter, setChapter] = useState<EpubChapterContent | null>(null);
  const [loadError, setLoadError] = useState<{ message: string; retry: () => void } | null>(null);
  const [initRetryTick, setInitRetryTick] = useState(0);
  const [spineIndex, setSpineIndex] = useState<number>(
    savedView?.spineIndex ?? initialAnchorSpine,
  );
  const [activeFragment, setActiveFragment] = useState<string | null>(null);
  const [blockIndex, setBlockIndex] = useState<number>(savedView?.blockIndex ?? 0);
  const [layout, setLayout] = useState<EpubLayoutMode>(savedView?.layout ?? 'scroll');
  const [writingMode, setWritingMode] = useState<EpubWritingMode>(
    savedView?.writingMode ?? 'horizontal',
  );
  const [verticalStepMode, setVerticalStepMode] = useState<EpubVerticalStepMode>(
    savedView?.verticalStepMode ?? 'page',
  );
  const [fontSize, setFontSize] = useState<number>(
    savedView?.fontSize ?? DEFAULT_EPUB_FONT_SIZE,
  );
  const [lineHeightIdx, setLineHeightIdx] = useState<number>(() => {
    if (!savedView) return 1;
    const idx = LINE_HEIGHTS.findIndex((v) => Math.abs(v - savedView.lineHeight) < 0.05);
    return idx >= 0 ? idx : 1;
  });
  const [marginLevel, setMarginLevel] = useState<number>(savedView?.marginLevel ?? 1);
  const [fontFamily, setFontFamily] = useState<EpubFontFamily>(
    savedView?.fontFamily ?? 'publisher',
  );
  const [styleMode, setStyleMode] = useState<EpubStyleMode>(
    savedView?.styleMode ?? 'publisher',
  );
  const [textAlign, setTextAlign] = useState<EpubTextAlign>(savedView?.textAlign ?? 'auto');
  const [hyphens, setHyphens] = useState<boolean>(savedView?.hyphens ?? false);
  const [orphanTighten, setOrphanTighten] = useState<boolean>(
    savedView?.orphanTighten ?? true,
  );
  const [measureWidth, setMeasureWidth] = useState<EpubMeasureWidth>(
    savedView?.measureWidth ?? 'normal',
  );
  const [paragraphSpacing, setParagraphSpacing] = useState<EpubParagraphSpacing>(
    savedView?.paragraphSpacing ?? 'normal',
  );
  const [fontWeight, setFontWeight] = useState<EpubFontWeight>(savedView?.fontWeight ?? 'normal');
  const [codeLineNumbers, setCodeLineNumbers] = useState<boolean>(
    savedView?.codeLineNumbers ?? false,
  );
  const [footnoteDisplay, setFootnoteDisplay] = useState<EpubFootnoteDisplay>(
    savedView?.footnoteDisplay ?? 'popup',
  );
  const [splitOpen, setSplitOpen] = useState<boolean>(
    savedView?.splitSpineIndex !== null && savedView?.splitSpineIndex !== undefined,
  );
  const [splitSpineIndex, setSplitSpineIndex] = useState<number>(
    savedView?.splitSpineIndex ?? initialAnchorSpine,
  );
  const [splitFragment, setSplitFragment] = useState<string | null>(null);
  const [missingAnchorToast, setMissingAnchorToast] = useState<boolean>(false);
  const [tocOpen, setTocOpen] = useState<boolean>(savedView?.tocOpen ?? false);
  const [sidebarTab, setSidebarTab] = useState<EpubSidebarTab>('toc');
  const [typographyOpen, setTypographyOpen] = useState<boolean>(false);
  const [pageIndex, setPageIndex] = useState<number>(savedView?.pageIndex ?? 0);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [trackWidth, setTrackWidth] = useState<number | null>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 820, h: 620 });
  const [layoutTick, setLayoutTick] = useState<number>(0);
  const [footnote, setFootnote] = useState<EpubFootnoteData | null>(null);
  const [lightboxMedia, setLightboxMedia] = useState<EpubLightboxMedia | null>(null);
  const [bookmarks, setBookmarks] = useState<DocBookmarkItem[]>([]);
  const [selectionMenu, setSelectionMenu] = useState<EpubSelectionMenuState | null>(null);
  const [propertiesOpen, setPropertiesOpen] = useState<boolean>(false);
  const [scrollRatio, setScrollRatio] = useState<number>(0);

  const chapterCacheRef = useRef<{ docId: number; map: Map<number, EpubChapterContent> }>({
    docId: tab.doc_id,
    map: new Map(),
  });
  if (chapterCacheRef.current.docId !== tab.doc_id) {
    chapterCacheRef.current = { docId: tab.doc_id, map: new Map() };
  }

  const cacheChapter = useCallback((ch: EpubChapterContent) => {
    const cache = chapterCacheRef.current.map;
    if (cache.has(ch.spine_index)) {
      cache.delete(ch.spine_index);
    }
    cache.set(ch.spine_index, ch);
    while (cache.size > 6) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }, []);

  // Full-book search state
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchCaseSensitive, setSearchCaseSensitive] = useState<boolean>(false);
  const [searchWholeWord, setSearchWholeWord] = useState<boolean>(false);
  const [searchUseRegex, setSearchUseRegex] = useState<boolean>(false);
  const [searchRegexInvalid, setSearchRegexInvalid] = useState<boolean>(false);
  const [searchMaxHits, setSearchMaxHits] = useState<number>(200);
  const [searchScope, setSearchScope] = useState<'book' | 'chapter'>('book');
  const [searching, setSearching] = useState<boolean>(false);
  const [searchHits, setSearchHits] = useState<EpubSearchHit[]>([]);
  const [searchTruncated, setSearchTruncated] = useState<boolean>(false);
  const [activeSearchHitIndex, setActiveSearchHitIndex] = useState<number>(0);
  const [chapterAnchors, setChapterAnchors] = useState<EpubChapterAnchorItem[]>([]);
  const [fxlZoom, setFxlZoom] = useState<'fit' | number>('fit');
  const [fxlSpreadEnabled, setFxlSpreadEnabled] = useState<boolean>(false);
  const [fxlPartnerChapter, setFxlPartnerChapter] = useState<EpubChapterContent | null>(null);
  const xrefHoverTimerRef = useRef<number | null>(null);
  const footnoteHoverCloseTimerRef = useRef<number | null>(null);
  const footnoteReturnFocusRef = useRef<HTMLElement | null>(null);
  const footnoteOpenedAtRef = useRef<number>(0);
  const searchFootnoteKeyRef = useRef<string | null>(null);
  const hoveredReferenceRef = useRef<HTMLElement | null>(null);
  const viewerRootRef = useRef<HTMLDivElement | null>(null);
  const scrollAtBottomSinceRef = useRef<number | null>(null);
  const resizeLockUntilRef = useRef<number>(0);
  const stableAnchorRef = useRef<{ spineIndex: number; blockIndex: number }>({
    spineIndex: initialAnchorSpine,
    blockIndex: savedView?.blockIndex ?? 0,
  });

  const history = useEpubNavigationHistory();
  const typographyWrapRef = useRef<HTMLDivElement | null>(null);

  const pageIndexRef = useRef<number>(pageIndex);
  pageIndexRef.current = pageIndex;
  const blockIndexRef = useRef<number>(blockIndex);
  blockIndexRef.current = blockIndex;
  const lastLayoutSnapshotRef = useRef<{
    spineIndex: number;
    layout: EpubLayoutMode;
    fontSize: number;
    lineHeight: number;
    marginLevel: number;
    fontFamily: EpubFontFamily;
    styleMode: EpubStyleMode;
    textAlign: EpubTextAlign;
    hyphens: boolean;
    measureWidth: EpubMeasureWidth;
    writingMode: EpubWritingMode;
    verticalStepMode: EpubVerticalStepMode;
    stageW: number;
    stageH: number;
  } | null>(null);
  const preservedVerticalAnchorRef = useRef<{
    spineIndex: number;
    anchor: VerticalLineAnchor;
  } | null>(null);
  const pendingVerticalRestoreRef = useRef<{
    spineIndex: number;
    anchor: VerticalLineAnchor;
    targetStepMode: EpubVerticalStepMode;
  } | null>(null);
  const writingModeSourceRef = useRef<{ docId: number; source?: EpubWritingModeSource }>({
    docId: tab.doc_id,
    source: savedView?.writingModeSource,
  });
  if (writingModeSourceRef.current.docId !== tab.doc_id) {
    writingModeSourceRef.current = { docId: tab.doc_id, source: savedView?.writingModeSource };
  }
  // Inline direction of the book text for horizontal layouts (right-to-left scripts).
  const [textDirection, setTextDirection] = useState<EpubTextDirection>('ltr');

  const lineHeight = LINE_HEIGHTS[lineHeightIdx] ?? 1.75;
  const padPx = MARGIN_VALUES[marginLevel] ?? 40;
  const isFixedLayout =
    Boolean(chapter?.is_fixed_layout) || book?.rendition_layout === 'pre-paginated';
  const isPaginated = !isFixedLayout && (layout === 'single' || layout === 'spread');
  const hidePaginatedScrollbar =
    isPaginated && !(writingMode === 'vertical' && verticalStepMode === 'line');
  const paginatedColumnHeight = computePaginatedColumnHeight(
    stageSize.h,
    fontSize,
    lineHeight,
  );
  const hasSidebar = Boolean(book && (book.toc.length > 0 || bookmarks.length > 0 || searchHits.length > 0));

  const latestRef = useRef({
    spineIndex,
    blockIndex,
    layout,
    writingMode,
    verticalStepMode,
    fontSize,
    lineHeight,
    marginLevel,
    fontFamily,
    styleMode,
    textAlign,
    hyphens,
    orphanTighten,
    measureWidth,
    paragraphSpacing,
    fontWeight,
    codeLineNumbers,
    footnoteDisplay,
    splitSpineIndex: splitOpen ? splitSpineIndex : null,
    tocOpen,
    pageIndex,
    ready: false,
  });
  latestRef.current = {
    spineIndex,
    blockIndex,
    layout,
    writingMode,
    verticalStepMode,
    fontSize,
    lineHeight,
    marginLevel,
    fontFamily,
    styleMode,
    textAlign,
    hyphens,
    orphanTighten,
    measureWidth,
    paragraphSpacing,
    fontWeight,
    codeLineNumbers,
    footnoteDisplay,
    splitSpineIndex: splitOpen ? splitSpineIndex : null,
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
      ...(writingModeSourceRef.current.source
        ? { writingModeSource: writingModeSourceRef.current.source }
        : {}),
      verticalStepMode: s.verticalStepMode,
      fontSize: s.fontSize,
      lineHeight: s.lineHeight,
      marginLevel: s.marginLevel,
      fontFamily: s.fontFamily,
      styleMode: s.styleMode,
      textAlign: s.textAlign,
      hyphens: s.hyphens,
      orphanTighten: s.orphanTighten,
      measureWidth: s.measureWidth,
      paragraphSpacing: s.paragraphSpacing,
      fontWeight: s.fontWeight,
      codeLineNumbers: s.codeLineNumbers,
      footnoteDisplay: s.footnoteDisplay,
      typographyVersion: EPUB_TYPOGRAPHY_VERSION,
      splitSpineIndex: s.splitSpineIndex,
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

  // Register flusher & persist reading state and CFI on unmount
  useEffect(() => {
    const unregister = registerViewerFlusher(tab.doc_id, persistEpubState);
    return () => {
      unregister();
      void persistEpubState();
    };
  }, [tab.doc_id, persistEpubState]);

  useEffect(() => {
    return () => {
      if (ignoreScrollTimerRef.current !== null) {
        window.clearTimeout(ignoreScrollTimerRef.current);
        ignoreScrollTimerRef.current = null;
      }
      if (scrollSnapTimerRef.current !== null) {
        window.clearTimeout(scrollSnapTimerRef.current);
        scrollSnapTimerRef.current = null;
      }
      if (xrefHoverTimerRef.current !== null) {
        window.clearTimeout(xrefHoverTimerRef.current);
        xrefHoverTimerRef.current = null;
      }
      if (footnoteHoverCloseTimerRef.current !== null) {
        window.clearTimeout(footnoteHoverCloseTimerRef.current);
        footnoteHoverCloseTimerRef.current = null;
      }
      if (searchReqIdRef.current > 0) {
        void engineClient.requestCancel(searchReqIdRef.current);
      }
    };
  }, []);

  const cancelFootnoteHoverClose = useCallback(() => {
    if (footnoteHoverCloseTimerRef.current !== null) {
      window.clearTimeout(footnoteHoverCloseTimerRef.current);
      footnoteHoverCloseTimerRef.current = null;
    }
  }, []);

  const openFootnote = useCallback(
    (data: EpubFootnoteData, reference: HTMLElement | null) => {
      cancelFootnoteHoverClose();
      footnoteReturnFocusRef.current = data.trigger === 'click' ? reference : null;
      footnoteOpenedAtRef.current = Date.now();
      setFootnote(data);
    },
    [cancelFootnoteHoverClose],
  );

  /** Closes the note pop-up; `restoreFocus` hands focus back to the reference that opened it. */
  const closeFootnote = useCallback(
    (restoreFocus = false) => {
      cancelFootnoteHoverClose();
      const reference = footnoteReturnFocusRef.current;
      footnoteReturnFocusRef.current = null;
      setFootnote(null);
      if (restoreFocus && reference?.isConnected) {
        reference.focus({ preventScroll: true });
      }
    },
    [cancelFootnoteHoverClose],
  );

  const scheduleFootnoteHoverClose = useCallback(() => {
    cancelFootnoteHoverClose();
    footnoteHoverCloseTimerRef.current = window.setTimeout(() => {
      footnoteHoverCloseTimerRef.current = null;
      setFootnote((cur) => (cur?.trigger === 'hover' ? null : cur));
    }, FOOTNOTE_HOVER_CLOSE_MS);
  }, [cancelFootnoteHoverClose]);

  // Clicked and search pop-ups close when the reader clicks elsewhere.
  useEffect(() => {
    if (!footnote || footnote.trigger === 'hover') return;
    const onPointerDown = (e: globalThis.MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest('[data-ov-footnote-popover]')) return;
      if (target && footnoteReturnFocusRef.current?.contains(target)) return;
      closeFootnote(false);
    };
    window.addEventListener('mousedown', onPointerDown, true);
    return () => window.removeEventListener('mousedown', onPointerDown, true);
  }, [footnote, closeFootnote]);

  // Load persisted SQLite bookmarks with hydrated previews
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
      if (e.key === 'Escape') {
        e.stopPropagation();
        setTypographyOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onEsc, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onEsc, true);
    };
  }, [typographyOpen]);

  // Measure reader stage
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = el.clientWidth || (rect.width > 0 ? Math.round(rect.width) : 820);
      const h = el.clientHeight || (rect.height > 0 ? Math.round(rect.height) : 620);
      setStageSize((prev) => {
        if (prev.w === w && prev.h === h) return prev;
        resizeLockUntilRef.current = Date.now() + 600;
        return { w, h };
      });
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [tocOpen, layout, writingMode, marginLevel, searchOpen, splitOpen]);

  // Re-paginate when chapter article dimensions change (e.g. async image/font loads)
  useEffect(() => {
    const article = contentRef.current;
    if (!article || !chapter || !isPaginated) return;
    let rafId: number | null = null;
    const bump = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setLayoutTick((n) => n + 1);
      });
    };
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(bump);
      ro.observe(article);
    }
    let cancelled = false;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) bump();
      });
    }
    return () => {
      cancelled = true;
      ro?.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [chapter, isPaginated, styleMode]);

  const formatEpubLoadError = useCallback(
    (err: unknown): string => {
      if (err && typeof err === 'object') {
        const code = (err as { code?: unknown }).code;
        const params = (err as { params?: Record<string, unknown> }).params ?? {};
        if (typeof code === 'string' && i18n.exists(`errors.${code}`)) {
          return t(`errors.${code}`, params);
        }
      }
      return t('errors.CORRUPTED_DOCUMENT');
    },
    [i18n, t],
  );

  const loadChapter = useCallback(
    async (
      targetSpine: number,
      targetBlock = 0,
      targetFragment: string | null = null,
      targetPageEdge: 'start' | 'end' | null = null,
    ) => {
      const seq = ++chapterLoadSeqRef.current;
      pendingTargetSpineRef.current = targetSpine;
      pendingBlockRef.current = targetBlock;
      pendingFragmentRef.current = targetFragment;
      pendingPageEdgeRef.current = targetPageEdge;
      preservedVerticalAnchorRef.current = null;
      pendingVerticalRestoreRef.current = null;
      scrollAtBottomSinceRef.current = null;
      stableAnchorRef.current = { spineIndex: targetSpine, blockIndex: targetBlock };
      setLoadError(null);
      setFootnote(null);
      setFxlPartnerChapter(null);
      setActiveFragment(targetFragment);
      if (targetSpine === spineIndex && chapter && (targetFragment || targetBlock >= 0)) {
        // Same-chapter target jump
        setBlockIndex(targetBlock);
        setLayoutTick((n) => n + 1);
        return chapter;
      }
      const cached = chapterCacheRef.current.map.get(targetSpine);
      if (cached) {
        cacheChapter(cached);
        setSpineIndex(cached.spine_index);
        setBlockIndex(targetBlock);
        setPageIndex(0);
        setScrollRatio(0);
        setChapter(cached);
        return cached;
      }
      try {
        const nextChapter = await engineClient.epubReadChapter(tab.doc_id, targetSpine);
        if (seq !== chapterLoadSeqRef.current) return null;
        cacheChapter(nextChapter);
        setSpineIndex(nextChapter.spine_index);
        setBlockIndex(targetBlock);
        setPageIndex(0);
        setScrollRatio(0);
        setChapter(nextChapter);
        return nextChapter;
      } catch (err) {
        if (seq !== chapterLoadSeqRef.current) return null;
        pendingTargetSpineRef.current = null;
        pendingPageEdgeRef.current = null;
        setLoadError({
          message: formatEpubLoadError(err),
          retry: () => {
            void loadChapter(targetSpine, targetBlock, targetFragment, targetPageEdge);
          },
        });
        return null;
      }
    },
    [tab.doc_id, spineIndex, chapter, cacheChapter, formatEpubLoadError],
  );

  // Background prefetch adjacent chapters (`next_index` & `prev_index`) into bounded LRU cache
  useEffect(() => {
    if (!chapter || !book) return;
    const rawTargets = [chapter.next_index, chapter.prev_index];
    if (isFixedLayout && chapter.next_index !== null && chapter.next_index + 1 < book.spine.length) {
      rawTargets.push(chapter.next_index + 1);
    }
    const targets = rawTargets.filter(
      (idx): idx is number =>
        idx !== null && idx !== undefined && !chapterCacheRef.current.map.has(idx),
    );
    if (targets.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      for (const targetIdx of targets) {
        if (cancelled) break;
        void engineClient
          .epubReadChapter(tab.doc_id, targetIdx)
          .then((ch) => {
            if (!cancelled) cacheChapter(ch);
          })
          .catch(() => {});
      }
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab.doc_id, book, chapter, isFixedLayout, cacheChapter]);

  // Load FXL partner page when two-page fixed-layout spread is active
  useEffect(() => {
    if (!isFixedLayout || !fxlSpreadEnabled || !chapter || !book) {
      setFxlPartnerChapter(null);
      return;
    }
    // Keep page 0 (cover) standalone; pair subsequent pages (1+2, 3+4, ...)
    if (chapter.spine_index === 0 || chapter.spine_index % 2 === 0 || chapter.next_index === null) {
      setFxlPartnerChapter(null);
      return;
    }
    const partnerIdx = chapter.next_index;
    const cached = chapterCacheRef.current.map.get(partnerIdx);
    if (cached) {
      setFxlPartnerChapter(cached);
      return;
    }
    let cancelled = false;
    void engineClient
      .epubReadChapter(tab.doc_id, partnerIdx)
      .then((ch) => {
        if (cancelled) return;
        cacheChapter(ch);
        setFxlPartnerChapter(ch);
      })
      .catch(() => {
        if (!cancelled) setFxlPartnerChapter(null);
      });
    return () => {
      cancelled = true;
    };
  }, [tab.doc_id, isFixedLayout, fxlSpreadEnabled, chapter, book, cacheChapter]);

  // Initial load: book metadata + CFI resolution
  useEffect(() => {
    let cancelled = false;
    async function initBook() {
      setLoadError(null);
      try {
        const info = await engineClient.epubGetBookInfo(tab.doc_id);
        if (cancelled) return;
        setBook(info);
        if (info.rendition_spread === 'both' || info.rendition_spread === 'landscape') {
          setFxlSpreadEnabled(true);
        }

        const curSaved =
          getViewerState<EpubTabViewState>(tab.doc_id) ??
          parsePersistedEpubState(initialMetaRef.current.viewState);
        const autoLayout = resolveBookLayout(info);
        setTextDirection(autoLayout.direction);
        if (!curSaved) {
          writingModeSourceRef.current.source = 'auto';
          if (autoLayout.writingMode === 'vertical') {
            setWritingMode('vertical');
            setLayout('single');
            setVerticalStepMode('page');
          }
        } else {
          const corrected = reconcileSavedWritingMode(curSaved, autoLayout);
          if (corrected) {
            writingModeSourceRef.current.source = 'auto';
            setWritingMode(corrected);
          }
        }

        let startSpine = curSaved?.spineIndex ?? 0;
        let startBlock = curSaved?.blockIndex ?? 0;
        let startFragment: string | null = null;
        const initialAnchor = initialMetaRef.current.anchor;
        if (!curSaved && initialAnchor?.kind === 'epub_cfi') {
          const resolved = await engineClient.epubResolveCfi(tab.doc_id, initialAnchor.cfi);
          if (cancelled) return;
          startSpine = resolved.spine_index;
          startBlock = resolved.block_index;
          startFragment = resolved.fragment ?? null;
        }
        await loadChapter(startSpine, startBlock, startFragment);
      } catch (err) {
        if (cancelled) return;
        setLoadError({
          message: formatEpubLoadError(err),
          retry: () => {
            setInitRetryTick((n) => n + 1);
          },
        });
      }
    }
    void initBook();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.doc_id, initRetryTick]);

  const armIgnoreScrollSync = useCallback(
    (durationMs = 140, expected?: { left: number; top: number } | null) => {
      if (ignoreScrollTimerRef.current !== null) {
        window.clearTimeout(ignoreScrollTimerRef.current);
        ignoreScrollTimerRef.current = null;
      }
      if (scrollSnapTimerRef.current !== null) {
        window.clearTimeout(scrollSnapTimerRef.current);
        scrollSnapTimerRef.current = null;
      }
      expectedScrollRef.current = expected ?? null;
      ignoreScrollSyncRef.current = true;
      ignoreScrollTimerRef.current = window.setTimeout(() => {
        ignoreScrollSyncRef.current = false;
        expectedScrollRef.current = null;
        ignoreScrollTimerRef.current = null;
      }, durationMs);
    },
    [],
  );

  const syncVisibleBlock = useCallback(
    (stage: HTMLElement, article: HTMLElement, updateStableAnchor = true) => {
      const parsed = captureVisibleBlockIndex(
        stage,
        article,
        writingMode,
        isPaginated,
        blockIndexRef.current,
      );
      if (parsed !== blockIndexRef.current) {
        blockIndexRef.current = parsed;
        setBlockIndex(parsed);
      }
      if (updateStableAnchor && chapter) {
        stableAnchorRef.current = { spineIndex: chapter.spine_index, blockIndex: parsed };
      }
    },
    [isPaginated, writingMode, chapter],
  );

  const scrollToPage = useCallback(
    (targetPage: number, strideOverride?: number, preserveStableAnchor = false) => {
      const stage = stageRef.current;
      pageIndexRef.current = targetPage;
      setPageIndex(targetPage);
      if (stage) {
        const stride =
          strideOverride ??
          (writingMode === 'horizontal'
            ? Math.max(240, stage.clientWidth || stageSize.w) + COLUMN_GAP
            : Math.max(200, stage.clientWidth || stageSize.w));
        const nextLeft = resolvePageScrollLeft(targetPage, stride, writingMode);
        armIgnoreScrollSync(140, { left: nextLeft, top: 0 });
        stage.scrollTop = 0;
        stage.scrollLeft = nextLeft;
        if (contentRef.current) {
          syncVisibleBlock(stage, contentRef.current, !preserveStableAnchor);
        }
      } else {
        armIgnoreScrollSync(140, null);
      }
    },
    [armIgnoreScrollSync, writingMode, stageSize.w, syncVisibleBlock],
  );

  const scrollToVerticalPixel = useCallback(
    (
      targetAbsOffset: number,
      pageStride: number,
      totalPageCount: number,
      preserveStableAnchor = false,
    ) => {
      const stage = stageRef.current;
      const maxScroll = stage
        ? Math.max(
            0,
            Math.max(contentRef.current?.scrollWidth ?? 0, stage.scrollWidth) -
              Math.max(200, stage.clientWidth || stageSize.w),
          )
        : targetAbsOffset;
      const clampedAbs = Math.max(0, Math.min(maxScroll, targetAbsOffset));
      const nextLeft = clampedAbs > 0 ? -clampedAbs : 0;
      armIgnoreScrollSync(140, { left: nextLeft, top: 0 });
      if (stage) {
        stage.scrollTop = 0;
        stage.scrollLeft = nextLeft;
        if (contentRef.current) {
          syncVisibleBlock(stage, contentRef.current, !preserveStableAnchor);
        }
      }
      const snapped = resolvePageFromScrollLeft(-clampedAbs, pageStride, totalPageCount);
      pageIndexRef.current = snapped;
      setPageIndex(snapped);
    },
    [armIgnoreScrollSync, stageSize.w, syncVisibleBlock],
  );

  // Scroll/snap an arbitrary element inside the stage (used by CFI/fragment restore & search hits)
  const focusElementInStage = useCallback(
    (
      el: HTMLElement,
      totalPageCount: number,
      pageStride: number,
      preserveStableAnchor = false,
    ) => {
      const stage = stageRef.current;
      if (!stage) return;
      if (isPaginated && writingMode === 'horizontal') {
        const rects =
          typeof el.getClientRects === 'function' ? Array.from(el.getClientRects()) : [];
        const firstRect = rects.find((r) => r.width > 0 || r.height > 0);
        const rectLeft = firstRect ? firstRect.left : el.getBoundingClientRect().left;
        const leftOffset = rectLeft - stage.getBoundingClientRect().left + stage.scrollLeft;
        const targetPage = Math.max(
          0,
          Math.min(totalPageCount - 1, Math.floor(Math.max(0, leftOffset + 4) / pageStride)),
        );
        scrollToPage(targetPage, pageStride, preserveStableAnchor);
      } else if (isPaginated) {
        const stageRect = stage.getBoundingClientRect();
        const targetRect = el.getBoundingClientRect();
        const rightOffset =
          stageRect.right > 0
            ? stageRect.right - targetRect.right + Math.abs(stage.scrollLeft)
            : Math.max(0, targetRect.left);
        const targetPage = Math.max(
          0,
          Math.min(totalPageCount - 1, Math.floor(Math.max(0, rightOffset) / pageStride)),
        );
        scrollToPage(targetPage, pageStride, preserveStableAnchor);
      } else {
        el.scrollIntoView?.({ block: 'center' });
      }
    },
    [isPaginated, writingMode, scrollToPage],
  );

  // Apply CFI / fragment scroll and compute paginated page counts after chapter renders
  useEffect(() => {
    const stage = stageRef.current;
    const article = contentRef.current;
    if (!chapter || !stage || !article) return;

    const prevSnap = lastLayoutSnapshotRef.current;
    const sameChapter = prevSnap !== null && prevSnap.spineIndex === chapter.spine_index;
    const reflowChanged =
      sameChapter &&
      (prevSnap.fontSize !== fontSize ||
        prevSnap.lineHeight !== lineHeight ||
        prevSnap.marginLevel !== marginLevel ||
        prevSnap.fontFamily !== fontFamily ||
        prevSnap.styleMode !== styleMode ||
        prevSnap.textAlign !== textAlign ||
        prevSnap.hyphens !== hyphens ||
        prevSnap.measureWidth !== measureWidth ||
        prevSnap.writingMode !== writingMode ||
        prevSnap.stageW !== stageSize.w ||
        prevSnap.stageH !== stageSize.h);
    const layoutChanged = prevSnap !== null && prevSnap.layout !== layout;
    lastLayoutSnapshotRef.current = {
      spineIndex: chapter.spine_index,
      layout,
      fontSize,
      lineHeight,
      marginLevel,
      fontFamily,
      styleMode,
      textAlign,
      hyphens,
      measureWidth,
      writingMode,
      verticalStepMode,
      stageW: stageSize.w,
      stageH: stageSize.h,
    };

    const hasMeasuredElement = (el: HTMLElement | null): el is HTMLElement => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    };

    // Pending intents are only consumed by the chapter they target.
    const ownsPending =
      pendingTargetSpineRef.current === null ||
      pendingTargetSpineRef.current === chapter.spine_index;

    const takePageEdge = (): 'start' | 'end' | null => {
      if (!ownsPending) return null;
      const edge = pendingPageEdgeRef.current;
      pendingPageEdgeRef.current = null;
      return edge;
    };

    // A pending block/fragment target, or `'start'` for an explicit jump to the top of the
    // chapter (block 0: TOC entry, history step, first figure; or a fragment that is missing).
    const findPendingTarget = (): HTMLElement | 'start' | null => {
      if (!ownsPending) return null;
      pendingTargetSpineRef.current = null;
      if (pendingFragmentRef.current) {
        const frag = pendingFragmentRef.current;
        pendingFragmentRef.current = null;
        pendingBlockRef.current = null;
        const found = article.querySelector<HTMLElement>(`[id="${CSS.escape(frag)}"]`);
        if (!found) {
          setMissingAnchorToast(true);
        }
        return found ?? 'start';
      }
      const blk = pendingBlockRef.current;
      pendingBlockRef.current = null;
      if (blk !== null && blk > 0) {
        return article.querySelector<HTMLElement>(`[data-ov-block="${blk}"]`);
      }
      return blk === 0 ? 'start' : null;
    };

    const liveW = stage.clientWidth || stageSize.w;
    const liveH = stage.clientHeight || stageSize.h;
    if (isPaginated && (Math.abs(liveW - stageSize.w) > 1 || Math.abs(liveH - stageSize.h) > 1)) {
      setStageSize({ w: liveW, h: liveH });
      return;
    }

    if (isPaginated && writingMode === 'horizontal') {
      stage.scrollTop = 0;
      const innerW = Math.max(240, stage.clientWidth || stageSize.w);
      const pageStride = innerW + COLUMN_GAP;
      const contentW = Math.max(article.scrollWidth || innerW, innerW);
      const count = Math.max(1, Math.ceil((contentW + COLUMN_GAP - 2) / pageStride));
      setTotalPages(count);
      setTrackWidth(count * pageStride - COLUMN_GAP);

      const pageEdge = takePageEdge();
      const pendingTarget = findPendingTarget();
      const stableBlk =
        stableAnchorRef.current.spineIndex === chapter.spine_index &&
        stableAnchorRef.current.blockIndex > 0
          ? stableAnchorRef.current.blockIndex
          : blockIndexRef.current;
      const reflowAnchor =
        !pendingTarget && !pageEdge && reflowChanged && stableBlk > 0
          ? article.querySelector<HTMLElement>(`[data-ov-block="${stableBlk}"]`)
          : null;
      if (pendingTarget instanceof HTMLElement) {
        focusElementInStage(pendingTarget, count, pageStride, false);
      } else if (pageEdge === 'end') {
        scrollToPage(count - 1, pageStride, false);
      } else if (pendingTarget === 'start') {
        scrollToPage(0, pageStride, false);
      } else if (hasMeasuredElement(reflowAnchor)) {
        focusElementInStage(reflowAnchor, count, pageStride, true);
      } else {
        const clampedPage = Math.max(0, Math.min(pageIndexRef.current, count - 1));
        scrollToPage(clampedPage, pageStride, reflowChanged);
      }
    } else if (isPaginated) {
      stage.scrollTop = 0;
      const pageStride = Math.max(200, stage.clientWidth || stageSize.w);
      // Measure only the article's intrinsic vertical width (never stage/track width)
      // so trackWidth padding on epub-paginated-track never feeds back into page count.
      const contentW = Math.max(article.scrollWidth || pageStride, pageStride);
      const count = Math.max(1, Math.ceil((contentW - 2) / pageStride));
      setTotalPages(count);
      setTrackWidth(verticalStepMode === 'page' ? count * pageStride : null);

      const pendingRestore =
        pendingVerticalRestoreRef.current?.spineIndex === chapter.spine_index
          ? pendingVerticalRestoreRef.current
          : null;
      pendingVerticalRestoreRef.current = null;

      const pageEdge = takePageEdge();
      const pendingTarget = findPendingTarget();
      const reflowAnchor =
        !pendingTarget && !pageEdge && reflowChanged && blockIndexRef.current > 0
          ? article.querySelector<HTMLElement>(`[data-ov-block="${blockIndexRef.current}"]`)
          : null;
      if (pendingTarget instanceof HTMLElement) {
        focusElementInStage(pendingTarget, count, pageStride);
      } else if (pageEdge === 'end') {
        scrollToPage(count - 1, pageStride);
      } else if (pendingTarget === 'start') {
        scrollToPage(0, pageStride);
      } else if (pendingRestore) {
        const dist = resolveVerticalAnchorDistance(article, pendingRestore.anchor);
        if (dist !== null) {
          if (pendingRestore.targetStepMode === 'page') {
            const targetPage = Math.max(0, Math.min(count - 1, Math.floor(dist / pageStride)));
            scrollToPage(targetPage, pageStride);
          } else {
            scrollToVerticalPixel(Math.round(dist), pageStride, count);
          }
        } else {
          const fallbackEl =
            pendingRestore.anchor.blockIndex > 0
              ? article.querySelector<HTMLElement>(
                  `[data-ov-block="${pendingRestore.anchor.blockIndex}"]`,
                )
              : null;
          if (hasMeasuredElement(fallbackEl)) {
            focusElementInStage(fallbackEl, count, pageStride);
          } else {
            const clampedPage = Math.max(0, Math.min(pageIndexRef.current, count - 1));
            scrollToPage(clampedPage, pageStride);
          }
        }
      } else if (hasMeasuredElement(reflowAnchor)) {
        focusElementInStage(reflowAnchor, count, pageStride);
      } else if (
        sameChapter &&
        !layoutChanged &&
        writingMode === 'vertical' &&
        verticalStepMode === 'line'
      ) {
        const curAbs = Math.abs(stage.scrollLeft);
        const maxScroll = Math.max(0, contentW - pageStride);
        if (curAbs > maxScroll) {
          scrollToVerticalPixel(maxScroll, pageStride, count);
        }
      } else {
        const clampedPage = Math.max(0, Math.min(pageIndexRef.current, count - 1));
        scrollToPage(clampedPage, pageStride);
      }
    } else {
      setTrackWidth(null);
      setTotalPages(1);
      const pageEdge = takePageEdge();
      const pendingRestore =
        pendingVerticalRestoreRef.current?.spineIndex === chapter.spine_index
          ? pendingVerticalRestoreRef.current
          : null;
      pendingVerticalRestoreRef.current = null;
      const pendingTarget = findPendingTarget();
      if (pendingTarget instanceof HTMLElement) {
        pendingTarget.scrollIntoView?.({ block: 'start' });
      } else if (pageEdge === 'end' && writingMode === 'horizontal') {
        // Continuing backwards from the next chapter (PageUp at its top).
        stage.scrollLeft = 0;
        stage.scrollTop = Math.max(0, stage.scrollHeight - stage.clientHeight);
      } else if (pendingTarget === 'start') {
        stage.scrollTop = 0;
        stage.scrollLeft = 0;
      } else if (pendingRestore && writingMode === 'vertical') {
        const dist = resolveVerticalAnchorDistance(article, pendingRestore.anchor);
        const pageStride = Math.max(200, stage.clientWidth || stageSize.w);
        if (dist !== null) {
          scrollToVerticalPixel(Math.max(0, Math.round(dist - padPx)), pageStride, 1);
        }
      } else if (reflowChanged && !layoutChanged) {
        const reflowAnchor =
          blockIndexRef.current > 0
            ? article.querySelector<HTMLElement>(`[data-ov-block="${blockIndexRef.current}"]`)
            : null;
        if (hasMeasuredElement(reflowAnchor)) {
          reflowAnchor.scrollIntoView?.({ block: 'start' });
        }
      } else if (!sameChapter || layoutChanged) {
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
    fontFamily,
    styleMode,
    textAlign,
    hyphens,
    orphanTighten,
    measureWidth,
    writingMode,
    verticalStepMode,
    padPx,
    stageSize.w,
    stageSize.h,
    layoutTick,
    scrollToPage,
    scrollToVerticalPixel,
    focusElementInStage,
  ]);

  const processedHtml = useMemo(() => {
    if (!chapter) return '';
    return wrapEpubChapterHtml(rewriteEpubResourceUrls(chapter.html, tab.doc_id), chapter.root);
  }, [chapter, tab.doc_id]);

  const processedCss = useMemo(() => {
    if (!chapter?.css || styleMode !== 'publisher') return '';
    return rewriteEpubResourceUrls(chapter.css, tab.doc_id);
  }, [chapter?.css, styleMode, tab.doc_id]);

  // Non-destructive orphan tightening (pulls 1-2 lonely trailing chars back onto previous line)
  useEffect(() => {
    const article = contentRef.current;
    if (!article || !processedHtml || !chapter) return;
    return scheduleEpubOrphanTightening(article, orphanTighten && !isFixedLayout, () => {
      if (isPaginated) setLayoutTick((n) => n + 1);
    });
  }, [
    processedHtml,
    chapter,
    orphanTighten,
    isFixedLayout,
    isPaginated,
    fontSize,
    lineHeight,
    fontFamily,
    styleMode,
    textAlign,
    hyphens,
    measureWidth,
    writingMode,
    stageSize.w,
    stageSize.h,
  ]);

  // Theme-adaptive publisher color/callout contrast guard
  useEffect(() => {
    const article = contentRef.current;
    if (!article || !processedHtml) return;
    applyEpubThemeContrastGuard(article, theme, styleMode);
  }, [processedHtml, theme, styleMode]);

  // Extract figures & tables quick anchors for the TOC sidebar
  useEffect(() => {
    const article = contentRef.current;
    if (!article || !processedHtml) {
      setChapterAnchors([]);
      return;
    }
    setChapterAnchors(extractChapterAnchors(article));
  }, [processedHtml, chapter?.spine_index]);

  // Auto-dismiss missing anchor hint toast
  useEffect(() => {
    if (!missingAnchorToast) return;
    const id = window.setTimeout(() => setMissingAnchorToast(false), 2400);
    return () => window.clearTimeout(id);
  }, [missingAnchorToast]);

  // Attach graceful offline/unsupported media fallback notice for <audio>/<video>
  useEffect(() => {
    const article = contentRef.current;
    if (!article || !processedHtml) return;
    const msg = t('epub_viewer.media_unavailable');
    const cleanups: Array<() => void> = [];

    const showFallback = (mediaEl: HTMLElement) => {
      if (mediaEl.dataset.ovMediaFallback === '1') return;
      mediaEl.dataset.ovMediaFallback = '1';
      if (!mediaEl.parentNode) return;
      const box = document.createElement('div');
      box.className = 'ov-epub-media-fallback';
      box.setAttribute('data-testid', 'epub-media-fallback');
      box.textContent = msg;
      mediaEl.parentNode.insertBefore(box, mediaEl.nextSibling);
    };

    for (const media of Array.from(article.querySelectorAll<HTMLMediaElement>('audio, video'))) {
      const hasSrc =
        Boolean(media.getAttribute('src')?.trim()) ||
        media.querySelectorAll('source[src]').length > 0;
      if (!hasSrc) {
        showFallback(media);
        continue;
      }
      const onErr = () => showFallback(media);
      media.addEventListener('error', onErr);
      for (const srcEl of Array.from(media.querySelectorAll('source'))) {
        srcEl.addEventListener('error', onErr);
        cleanups.push(() => srcEl.removeEventListener('error', onErr));
      }
      cleanups.push(() => media.removeEventListener('error', onErr));
    }

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [processedHtml, t]);

  // Enhance <pre> code blocks with language badge, wrap/scroll toggle, optional line numbers & copy
  useEffect(() => {
    const article = contentRef.current;
    if (!article || !processedHtml) return;
    const copyLabel = t('epub_viewer.copy_code');
    const copiedLabel = t('epub_viewer.copied_code');
    const wrapLabel = t('epub_viewer.code_wrap');
    const scrollLabel = t('epub_viewer.code_scroll');
    const cleanups: Array<() => void> = [];
    let cancelled = false;
    let rafHandle: number | null = null;

    const decoratePre = (pre: HTMLPreElement) => {
      const existingWrap = pre.closest('.ov-epub-code-wrap');
      if (existingWrap) {
        // Sync line-number gutter state when toggling setting on already-wrapped blocks
        const body = existingWrap.querySelector<HTMLElement>('.ov-epub-code-body');
        const oldGutter = existingWrap.querySelector('.ov-epub-code-gutter');
        if (codeLineNumbers && body && !oldGutter) {
          const lineCount = Math.max(1, (pre.textContent ?? '').split('\n').length);
          const gutter = document.createElement('div');
          gutter.className = 'ov-epub-code-gutter';
          gutter.setAttribute('data-testid', 'epub-code-gutter');
          gutter.setAttribute('aria-hidden', 'true');
          gutter.textContent = Array.from({ length: lineCount }, (_, i) => String(i + 1)).join('\n');
          gutter.style.whiteSpace = 'pre';
          body.insertBefore(gutter, pre);
        } else if (!codeLineNumbers && oldGutter) {
          oldGutter.remove();
        }
        return;
      }
      const rawCode = pre.textContent ?? '';
      if (!rawCode.trim() || !pre.parentNode) return;

      const wrap = document.createElement('div');
      wrap.className = 'ov-epub-code-wrap';

      const body = document.createElement('div');
      body.className = 'ov-epub-code-body';
      pre.classList.add('min-w-0');

      const toolbar = document.createElement('div');
      toolbar.className = 'ov-epub-code-toolbar';

      const lang = extractCodeLanguage(pre);
      if (lang) {
        const badge = document.createElement('span');
        badge.className = 'ov-epub-code-lang';
        badge.setAttribute('data-testid', 'epub-code-lang-badge');
        badge.textContent = lang;
        toolbar.appendChild(badge);
      }

      const isWideCode = rawCode.split('\n').some((l) => l.length > 84);
      if (!isPaginated && isWideCode) {
        pre.classList.add('ov-epub-code-nowrap');
      }

      const wrapBtn = document.createElement('button');
      wrapBtn.type = 'button';
      wrapBtn.setAttribute('data-testid', 'epub-code-wrap-btn');
      wrapBtn.className =
        'ov-btn-ghost h-5 border border-[var(--ov-border)] bg-[var(--ov-bg)] px-1.5 text-[10px] text-[var(--ov-muted)]';
      const syncWrapBtn = () => {
        const isNowrap = pre.classList.contains('ov-epub-code-nowrap');
        wrapBtn.textContent = isNowrap ? wrapLabel : scrollLabel;
        wrapBtn.setAttribute('aria-pressed', isNowrap ? 'true' : 'false');
      };
      syncWrapBtn();
      const onToggleWrap = (ev: globalThis.MouseEvent) => {
        ev.stopPropagation();
        pre.classList.toggle('ov-epub-code-nowrap');
        syncWrapBtn();
      };
      wrapBtn.addEventListener('click', onToggleWrap);
      toolbar.appendChild(wrapBtn);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-testid', 'epub-code-copy-btn');
      btn.className =
        'ov-epub-code-copy ov-btn-ghost h-5 border border-[var(--ov-border)] bg-[var(--ov-bg)] px-2 text-[10px] text-[var(--ov-fg)]';
      btn.textContent = copyLabel;

      let timer: number | null = null;
      const onCopy = (ev: globalThis.MouseEvent) => {
        ev.stopPropagation();
        void navigator.clipboard?.writeText(rawCode);
        btn.textContent = copiedLabel;
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          btn.textContent = copyLabel;
          timer = null;
        }, 1200);
      };
      btn.addEventListener('click', onCopy);
      toolbar.appendChild(btn);

      pre.parentNode.insertBefore(wrap, pre);
      if (codeLineNumbers) {
        const lineCount = Math.max(1, rawCode.replace(/\n$/, '').split('\n').length);
        const gutter = document.createElement('div');
        gutter.className = 'ov-epub-code-gutter';
        gutter.setAttribute('data-testid', 'epub-code-gutter');
        gutter.setAttribute('aria-hidden', 'true');
        gutter.style.whiteSpace = 'pre';
        gutter.textContent = Array.from({ length: lineCount }, (_, i) => String(i + 1)).join('\n');
        body.appendChild(gutter);
      }
      body.appendChild(pre);
      wrap.appendChild(body);
      wrap.appendChild(toolbar);

      cleanups.push(() => {
        if (timer !== null) window.clearTimeout(timer);
        btn.removeEventListener('click', onCopy);
        wrapBtn.removeEventListener('click', onToggleWrap);
      });
    };

    const pres = Array.from(article.querySelectorAll('pre'));
    if (pres.length <= 16 || typeof window.requestAnimationFrame !== 'function') {
      for (const pre of pres) decoratePre(pre);
    } else {
      let idx = 0;
      const runBatch = () => {
        if (cancelled) return;
        const limit = Math.min(pres.length, idx + 12);
        for (; idx < limit; idx += 1) {
          decoratePre(pres[idx]);
        }
        if (idx < pres.length) {
          rafHandle = window.requestAnimationFrame(runBatch);
        }
      };
      runBatch();
    }

    return () => {
      cancelled = true;
      if (rafHandle !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafHandle);
      }
      for (const fn of cleanups) fn();
    };
  }, [processedHtml, isPaginated, codeLineNumbers, t]);

  const effectiveSearchSpine = searchScope === 'chapter' ? spineIndex : null;

  // Execute full-book (or chapter-scoped) search via Rust engine (debounced + cancellable)
  useEffect(() => {
    if (!searchOpen) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchHits([]);
      setSearchTruncated(false);
      setSearchRegexInvalid(false);
      setActiveSearchHitIndex(0);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      if (searchReqIdRef.current > 0) {
        void engineClient.requestCancel(searchReqIdRef.current);
      }
      const reqId = nextEngineRequestId();
      searchReqIdRef.current = reqId;
      const callPromise = searchUseRegex
        ? engineClient.epubSearch(
            tab.doc_id,
            trimmed,
            searchCaseSensitive,
            searchMaxHits,
            reqId,
            searchWholeWord,
            effectiveSearchSpine,
            true,
          )
        : engineClient.epubSearch(
            tab.doc_id,
            trimmed,
            searchCaseSensitive,
            searchMaxHits,
            reqId,
            searchWholeWord,
            effectiveSearchSpine,
          );
      void callPromise
        .then((res) => {
          if (cancelled || res.cancelled) return;
          setSearchRegexInvalid(Boolean(res.regex_invalid));
          setSearchHits(res.hits);
          setSearchTruncated(res.truncated);
          setActiveSearchHitIndex(0);
          if (res.hits.length > 0) {
            const first = res.hits[0];
            pendingSearchTargetRef.current = {
              spineIndex: first.spine_index,
              blockIndex: first.block_index,
              occurrenceInBlock: first.occurrence_in_block,
            };
            if (first.spine_index !== spineIndex) {
              void loadChapter(first.spine_index, first.block_index, null, 'start');
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tab.doc_id,
    searchOpen,
    searchQuery,
    searchCaseSensitive,
    searchWholeWord,
    searchUseRegex,
    searchMaxHits,
    effectiveSearchSpine,
  ]);

  // Apply live search highlights inside active chapter & jump to active hit mark
  useEffect(() => {
    const article = contentRef.current;
    const stage = stageRef.current;
    if (!article || !chapter) return;

    unwrapEpubSearchMarks(article);
    if (!searchOpen || !searchQuery.trim() || searchRegexInvalid) {
      searchFootnoteKeyRef.current = null;
      return;
    }

    const marks = applyEpubSearchMarks(
      article,
      searchQuery,
      searchCaseSensitive,
      searchWholeWord,
      searchUseRegex,
    );
    if (marks.length === 0) return;

    const activeHit = searchHits[activeSearchHitIndex];
    let targetMarks: HTMLElement[] = [];
    if (activeHit && activeHit.spine_index === chapter.spine_index) {
      const blockEl = article.querySelector<HTMLElement>(
        `[data-ov-block="${activeHit.block_index}"]`,
      );
      if (blockEl) {
        const occMarks = Array.from(
          blockEl.querySelectorAll<HTMLElement>(
            `mark.ov-epub-hit[data-ov-hit-occ="${activeHit.occurrence_in_block}"]`,
          ),
        );
        if (occMarks.length > 0) {
          targetMarks = occMarks;
        } else {
          const fallback = blockEl.querySelector<HTMLElement>('mark.ov-epub-hit');
          if (fallback) targetMarks = [fallback];
        }
      }
    }
    if (targetMarks.length === 0) {
      targetMarks = [marks[0]];
    }

    for (const tm of targetMarks) {
      tm.classList.add('ov-epub-hit-active');
    }
    const firstMark = targetMarks[0];
    const innerW = stage ? Math.max(240, stage.clientWidth || stageSize.w) : 0;
    const pageStride = writingMode === 'horizontal' ? innerW + COLUMN_GAP : Math.max(200, innerW);
    // A hit inside a footnote that pop-up mode hides: show its reference and the note itself.
    const hiddenNote =
      footnoteDisplay === 'popup' && firstMark ? findPopupFootnoteContainer(firstMark) : null;
    if (hiddenNote) {
      const reference = findNoteReference(article, hiddenNote);
      if (stage && reference) {
        focusElementInStage(reference, totalPages, pageStride);
      }
      const key = `${chapter.spine_index}\u0000${searchQuery}\u0000${activeSearchHitIndex}`;
      if (searchFootnoteKeyRef.current !== key) {
        searchFootnoteKeyRef.current = key;
        openFootnote(
          {
            label: reference?.textContent?.trim() ?? '',
            html: hiddenNote.innerHTML,
            targetSpine: chapter.spine_index,
            targetFragment: hiddenNote.id || null,
            mode: 'footnote',
            trigger: 'search',
            anchorRect: reference ? rectOfElement(reference) : null,
            targetHidden: true,
            root: chapter.root,
          },
          null,
        );
      }
    } else if (stage && firstMark) {
      focusElementInStage(firstMark, totalPages, pageStride);
    }
    pendingSearchTargetRef.current = null;
  }, [
    processedHtml,
    chapter,
    searchOpen,
    searchQuery,
    searchCaseSensitive,
    searchWholeWord,
    searchUseRegex,
    searchRegexInvalid,
    searchHits,
    activeSearchHitIndex,
    totalPages,
    stageSize.w,
    writingMode,
    focusElementInStage,
    footnoteDisplay,
    openFootnote,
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
    verticalStepMode,
    fontSize,
    lineHeight,
    marginLevel,
    fontFamily,
    styleMode,
    textAlign,
    hyphens,
    orphanTighten,
    measureWidth,
    paragraphSpacing,
    fontWeight,
    codeLineNumbers,
    footnoteDisplay,
    splitOpen,
    splitSpineIndex,
    tocOpen,
    pageIndex,
    persistEpubState,
  ]);

  const loadChapterForSplit = useCallback(
    async (targetIdx: number): Promise<EpubChapterContent | null> => {
      const cached = chapterCacheRef.current.map.get(targetIdx);
      if (cached) return cached;
      try {
        const ch = await engineClient.epubReadChapter(tab.doc_id, targetIdx);
        cacheChapter(ch);
        return ch;
      } catch {
        return null;
      }
    },
    [tab.doc_id, cacheChapter],
  );

  const currentNavLocation = useCallback(
    () => ({
      spineIndex,
      blockIndex,
      pageIndex: pageIndexRef.current,
      fragment: activeFragment,
    }),
    [spineIndex, blockIndex, activeFragment],
  );

  const navigateWithHistory = useCallback(
    (targetSpine: number, targetBlock = 0, targetFragment: string | null = null) => {
      history.pushLocation(currentNavLocation());
      void loadChapter(targetSpine, targetBlock, targetFragment, 'start');
    },
    [history, currentNavLocation, loadChapter],
  );

  const handleGoBack = useCallback(() => {
    const dest = history.popBack(currentNavLocation());
    if (!dest) return;
    void loadChapter(dest.spineIndex, dest.blockIndex, dest.fragment, 'start');
  }, [history, currentNavLocation, loadChapter]);

  const handleGoForward = useCallback(() => {
    const dest = history.popForward(currentNavLocation());
    if (!dest) return;
    void loadChapter(dest.spineIndex, dest.blockIndex, dest.fragment, 'start');
  }, [history, currentNavLocation, loadChapter]);

  const jumpToSearchHit = useCallback(
    (nextIndex: number) => {
      if (searchHits.length === 0) return;
      const wrapped = ((nextIndex % searchHits.length) + searchHits.length) % searchHits.length;
      setActiveSearchHitIndex(wrapped);
      const hit = searchHits[wrapped];
      pendingSearchTargetRef.current = {
        spineIndex: hit.spine_index,
        blockIndex: hit.block_index,
        occurrenceInBlock: hit.occurrence_in_block,
      };
      if (hit.spine_index !== spineIndex) {
        void loadChapter(hit.spine_index, hit.block_index, null, 'start');
      }
    },
    [searchHits, spineIndex, loadChapter],
  );

  const handleAddBookmark = useCallback(
    async (targetSpine: number, targetBlock: number, charOffset = 0, customLabel?: string) => {
      const chTitle =
        chapter?.title ||
        t('epub_viewer.bookmark_untitled_chapter', {
          index: formatInteger(i18n.language, targetSpine + 1),
        });
      const title = customLabel?.trim()
        ? t('epub_viewer.bookmark_title_with_excerpt', {
            chapter: chTitle,
            excerpt: customLabel.trim().slice(0, 48),
          })
        : chTitle;
      const saved = await engineClient.docUpsertBookmark(tab.doc_id, null, title, {
        kind: 'epub_cfi',
        spine_index: targetSpine,
        cfi: formatEpubCfi(targetSpine, targetBlock, charOffset),
      });
      setBookmarks((prev) => {
        const filtered = prev.filter((b) => b.id !== saved.id);
        return [...filtered, saved];
      });
    },
    [tab.doc_id, chapter?.title, t, i18n.language],
  );

  const handleSelectBookmark = useCallback(
    async (bm: DocBookmarkItem) => {
      if (bm.anchor.kind !== 'epub_cfi') return;
      const resolved = await engineClient.epubResolveCfi(tab.doc_id, bm.anchor.cfi);
      navigateWithHistory(resolved.spine_index, resolved.block_index, resolved.fragment ?? null);
    },
    [tab.doc_id, navigateWithHistory],
  );

  const handleDeleteBookmark = useCallback(
    async (bookmarkId: string) => {
      await engineClient.docDeleteBookmark(tab.doc_id, bookmarkId);
      setBookmarks((prev) => prev.filter((b) => b.id !== bookmarkId));
    },
    [tab.doc_id],
  );

  const stepPageOrChapter = useCallback(
    (delta: number) => {
      if (!chapter) return;
      closeFootnote(false);
      preservedVerticalAnchorRef.current = null;
      if (isPaginated && !(writingMode === 'vertical' && verticalStepMode === 'line')) {
        const nextPage = pageIndexRef.current + delta;
        if (nextPage >= 0 && nextPage < totalPages) {
          scrollToPage(nextPage);
          return;
        }
        if (delta > 0 && chapter.next_index !== null) {
          void loadChapter(chapter.next_index, 0, null, 'start');
        } else if (delta < 0 && chapter.prev_index !== null) {
          void loadChapter(chapter.prev_index, 0, null, 'end');
        }
        return;
      }
      if (writingMode === 'vertical' && stageRef.current) {
        const stage = stageRef.current;
        const pageStride = Math.max(200, stage.clientWidth || stageSize.w);
        const contentW = Math.max(contentRef.current?.scrollWidth ?? 0, stage.scrollWidth);
        const maxScroll = Math.max(0, contentW - pageStride);
        const curAbs = Math.abs(stage.scrollLeft);
        if (delta > 0 && curAbs >= maxScroll - 2) {
          if (chapter.next_index !== null) {
            void loadChapter(chapter.next_index, 0, null, 'start');
          }
          return;
        }
        if (delta < 0 && curAbs <= 2) {
          if (chapter.prev_index !== null) {
            void loadChapter(chapter.prev_index, 0, null, 'end');
          }
          return;
        }
        const nextAbs = Math.max(0, Math.min(maxScroll, curAbs + delta * pageStride));
        scrollToVerticalPixel(nextAbs, pageStride, Math.max(1, totalPages));
        if (!isPaginated) {
          setScrollRatio(maxScroll > 0 ? Math.min(1, nextAbs / maxScroll) : 0);
        }
        return;
      }
      if (delta > 0 && isFixedLayout && fxlSpreadEnabled && fxlPartnerChapter) {
        if (fxlPartnerChapter.next_index !== null) {
          void loadChapter(fxlPartnerChapter.next_index, 0, null, 'start');
        }
        return;
      }
      if (delta < 0 && isFixedLayout && fxlSpreadEnabled && chapter.prev_index !== null && chapter.prev_index > 1) {
        const pairLeft = chapter.prev_index % 2 === 0 ? chapter.prev_index - 1 : chapter.prev_index;
        void loadChapter(pairLeft, 0, null, 'end');
        return;
      }
      if (delta > 0 && chapter.next_index !== null) {
        void loadChapter(chapter.next_index, 0, null, 'start');
      } else if (delta < 0 && chapter.prev_index !== null) {
        // Horizontal scroll mode treats this as "previous chapter" (opened at its start);
        // paging layouts continue from the previous chapter's last page.
        const scrollMode = !isPaginated && !isFixedLayout && writingMode === 'horizontal';
        void loadChapter(chapter.prev_index, 0, null, scrollMode ? 'start' : 'end');
      }
    },
    [
      chapter,
      isPaginated,
      isFixedLayout,
      fxlSpreadEnabled,
      fxlPartnerChapter,
      totalPages,
      writingMode,
      verticalStepMode,
      stageSize.w,
      loadChapter,
      scrollToPage,
      scrollToVerticalPixel,
      closeFootnote,
    ],
  );

  /**
   * Horizontal scroll mode: scroll one screen (keeping one line of overlap). At the end of the
   * chapter, continue at the start of the next one; at the top, at the end of the previous one.
   */
  const scrollByScreen = useCallback(
    (delta: number) => {
      const stage = stageRef.current;
      if (!stage || !chapter) return;
      closeFootnote(false);
      const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight);
      if (delta > 0 && stage.scrollTop >= maxScroll - 2) {
        if (chapter.next_index !== null) {
          void loadChapter(chapter.next_index, 0, null, 'start');
        }
        return;
      }
      if (delta < 0 && stage.scrollTop <= 2) {
        if (chapter.prev_index !== null) {
          void loadChapter(chapter.prev_index, 0, null, 'end');
        }
        return;
      }
      const overlap = Math.round(fontSize * lineHeight);
      const step = Math.max(40, stage.clientHeight - overlap);
      stage.scrollTop = Math.max(0, Math.min(maxScroll, stage.scrollTop + delta * step));
    },
    [chapter, fontSize, lineHeight, loadChapter, closeFootnote],
  );

  const stepVerticalLines = useCallback(
    (deltaLines: number) => {
      if (!chapter || writingMode !== 'vertical') return;
      const stage = stageRef.current;
      if (!stage) return;
      closeFootnote(false);
      preservedVerticalAnchorRef.current = null;
      const pageStride = Math.max(200, stage.clientWidth || stageSize.w);
      const contentW = Math.max(contentRef.current?.scrollWidth ?? 0, stage.scrollWidth);
      const maxScroll = Math.max(0, contentW - pageStride);
      const curAbs = Math.abs(stage.scrollLeft);
      if (deltaLines > 0 && curAbs >= maxScroll - 2) {
        if (chapter.next_index !== null) {
          void loadChapter(chapter.next_index, 0, null, 'start');
        }
        return;
      }
      if (deltaLines < 0 && curAbs <= 2) {
        if (chapter.prev_index !== null) {
          void loadChapter(chapter.prev_index, 0, null, 'end');
        }
        return;
      }
      const linePx = Math.max(18, Math.round(fontSize * lineHeight));
      const nextAbs = Math.max(0, Math.min(maxScroll, curAbs + deltaLines * linePx));
      scrollToVerticalPixel(nextAbs, pageStride, Math.max(1, totalPages));
      if (!isPaginated) {
        setScrollRatio(maxScroll > 0 ? Math.min(1, nextAbs / maxScroll) : 0);
      }
    },
    [
      chapter,
      writingMode,
      stageSize.w,
      fontSize,
      lineHeight,
      totalPages,
      isPaginated,
      loadChapter,
      scrollToVerticalPixel,
      closeFootnote,
    ],
  );

  const handleVerticalStepModeChange = useCallback(
    (nextStepMode: EpubVerticalStepMode) => {
      if (nextStepMode === verticalStepMode) return;
      const stage = stageRef.current;
      const article = contentRef.current;
      if (stage && article && chapter) {
        const anchor =
          preservedVerticalAnchorRef.current?.spineIndex === chapter.spine_index
            ? preservedVerticalAnchorRef.current.anchor
            : captureVerticalLineAnchor(stage, article, blockIndexRef.current);
        preservedVerticalAnchorRef.current = { spineIndex: chapter.spine_index, anchor };
        pendingVerticalRestoreRef.current = {
          spineIndex: chapter.spine_index,
          anchor,
          targetStepMode: nextStepMode,
        };
      }
      setVerticalStepMode(nextStepMode);
      if (nextStepMode === 'page' && layout === 'scroll') {
        setLayout('single');
      }
    },
    [verticalStepMode, chapter, layout],
  );

  function captureAndLockLiveBlock(): number {
    const stage = stageRef.current;
    const article = contentRef.current;
    const liveBlock =
      stage && article && chapter
        ? captureVisibleBlockIndex(
            stage,
            article,
            writingMode,
            isPaginated,
            blockIndexRef.current,
          )
        : blockIndexRef.current;
    if (liveBlock !== blockIndexRef.current) {
      blockIndexRef.current = liveBlock;
      setBlockIndex(liveBlock);
    }
    pendingTargetSpineRef.current = chapter?.spine_index ?? null;
    pendingBlockRef.current = liveBlock > 0 ? liveBlock : null;
    pendingFragmentRef.current = null;
    pendingPageEdgeRef.current = null;
    return liveBlock;
  }

  function handleLayoutChange(nextLayout: EpubLayoutMode) {
    if (nextLayout === layout) return;
    const stage = stageRef.current;
    const article = contentRef.current;
    const liveBlock = captureAndLockLiveBlock();
    if (writingMode === 'vertical' && stage && article && chapter) {
      const anchor =
        preservedVerticalAnchorRef.current?.spineIndex === chapter.spine_index
          ? preservedVerticalAnchorRef.current.anchor
          : captureVerticalLineAnchor(stage, article, liveBlock);
      preservedVerticalAnchorRef.current = { spineIndex: chapter.spine_index, anchor };
      pendingVerticalRestoreRef.current = {
        spineIndex: chapter.spine_index,
        anchor,
        targetStepMode: nextLayout === 'scroll' ? 'line' : verticalStepMode,
      };
    }
    armIgnoreScrollSync(160, { left: 0, top: 0 });
    if (stage) {
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
    }
    setTrackWidth(null);
    setLayout(nextLayout);
  }

  function handleWritingModeChange(nextMode: EpubWritingMode) {
    if (nextMode === writingMode) return;
    const stage = stageRef.current;
    captureAndLockLiveBlock();
    preservedVerticalAnchorRef.current = null;
    pendingVerticalRestoreRef.current = null;
    armIgnoreScrollSync(160, { left: 0, top: 0 });
    if (stage) {
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
    }
    setTrackWidth(null);
    writingModeSourceRef.current.source = 'user';
    setWritingMode(nextMode);
    if (nextMode === 'vertical' && verticalStepMode === 'page' && layout === 'scroll') {
      setLayout('single');
    }
  }

  // Keyboard shortcuts: Ctrl+F search, Alt+ArrowLeft/Right history, Ctrl+0 reset, Arrow page/line turns
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 0);
        return;
      }
      const targetEl = e.target instanceof Element ? e.target : null;
      if (
        targetEl &&
        ((targetEl as HTMLElement).isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(targetEl.tagName))
      ) {
        return;
      }
      const isInteractiveControl =
        targetEl !== null &&
        (['BUTTON', 'A'].includes(targetEl.tagName) ||
          targetEl.getAttribute('role') === 'button');
      if (isInteractiveControl) {
        // Keep Enter/Space activating the focused button/link and let menus/dialogs/TOC handle arrows.
        if (
          e.key === ' ' ||
          e.key === 'Enter' ||
          targetEl.closest(
            '[role="menu"], [role="dialog"], .ov-popover, [data-testid="epub-toc-sidebar"]',
          )
        ) {
          return;
        }
      }
      const horizontalScroll = !isPaginated && !isFixedLayout && writingMode === 'horizontal';
      if (e.key === ' ' && (isPaginated || isFixedLayout)) {
        e.preventDefault();
        stepPageOrChapter(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === ' ' && horizontalScroll) {
        e.preventDefault();
        scrollByScreen(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleGoBack();
        return;
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        handleGoForward();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')) {
        e.preventDefault();
        setFontSize(DEFAULT_EPUB_FONT_SIZE);
        return;
      }
      if (e.key === 'PageDown') {
        e.preventDefault();
        if (horizontalScroll) {
          scrollByScreen(1);
        } else {
          stepPageOrChapter(1);
        }
        return;
      }
      if (e.key === 'PageUp') {
        e.preventDefault();
        if (horizontalScroll) {
          scrollByScreen(-1);
        } else {
          stepPageOrChapter(-1);
        }
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (writingMode === 'vertical') {
          if (e.shiftKey) {
            stepVerticalLines(-1);
          } else if (verticalStepMode === 'line') {
            stepVerticalLines(-2);
          } else {
            stepPageOrChapter(-1);
          }
        } else {
          stepPageOrChapter(1);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (writingMode === 'vertical') {
          if (e.shiftKey) {
            stepVerticalLines(1);
          } else if (verticalStepMode === 'line') {
            stepVerticalLines(2);
          } else {
            stepPageOrChapter(1);
          }
        } else {
          stepPageOrChapter(-1);
        }
      } else if (
        e.key === 'ArrowDown' &&
        writingMode === 'vertical' &&
        (verticalStepMode === 'line' || !isPaginated)
      ) {
        e.preventDefault();
        stepVerticalLines(1);
      } else if (
        e.key === 'ArrowUp' &&
        writingMode === 'vertical' &&
        (verticalStepMode === 'line' || !isPaginated)
      ) {
        e.preventDefault();
        stepVerticalLines(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    stepPageOrChapter,
    stepVerticalLines,
    scrollByScreen,
    writingMode,
    verticalStepMode,
    isPaginated,
    isFixedLayout,
    handleGoBack,
    handleGoForward,
  ]);

  function handleStageScroll() {
    const stage = stageRef.current;
    const article = contentRef.current;
    if (!stage || !article || !chapter) return;

    if (isPaginated && stage.scrollTop !== 0) {
      stage.scrollTop = 0;
    }
    if (ignoreScrollSyncRef.current) {
      const exp = expectedScrollRef.current;
      const matchesExpected =
        exp !== null &&
        Math.abs(stage.scrollLeft - exp.left) <= 2 &&
        Math.abs(stage.scrollTop - exp.top) <= 2;
      if (matchesExpected || pendingBlockRef.current !== null) {
        return;
      }
      // Genuine user/test scroll moved away from programmatic offset -> resume sync.
      ignoreScrollSyncRef.current = false;
      expectedScrollRef.current = null;
    }

    // Reading on moves away from the reference a pop-up is attached to.
    if (footnote && Date.now() - footnoteOpenedAtRef.current > FOOTNOTE_SCROLL_GRACE_MS) {
      closeFootnote(false);
    }

    preservedVerticalAnchorRef.current = null;

    if (isPaginated) {
      const innerW = Math.max(240, stage.clientWidth || stageSize.w);
      const pageStride = writingMode === 'horizontal' ? innerW + COLUMN_GAP : Math.max(200, innerW);
      const snapped = resolvePageFromScrollLeft(stage.scrollLeft, pageStride, totalPages);
      if (snapped !== pageIndexRef.current) {
        pageIndexRef.current = snapped;
        setPageIndex(snapped);
      }
      if (hidePaginatedScrollbar && totalPages > 1) {
        if (scrollSnapTimerRef.current !== null) {
          window.clearTimeout(scrollSnapTimerRef.current);
        }
        scrollSnapTimerRef.current = window.setTimeout(() => {
          scrollSnapTimerRef.current = null;
          const activeStage = stageRef.current;
          if (!activeStage || ignoreScrollSyncRef.current) return;
          const expectedLeft = resolvePageScrollLeft(snapped, pageStride, writingMode);
          if (Math.abs(activeStage.scrollLeft - expectedLeft) > 2) {
            armIgnoreScrollSync(100);
            activeStage.scrollLeft = expectedLeft;
          }
        }, 120);
      }
    } else if (writingMode === 'vertical') {
      const maxScroll = Math.max(0, stage.scrollWidth - stage.clientWidth);
      setScrollRatio(maxScroll > 0 ? Math.min(1, Math.abs(stage.scrollLeft) / maxScroll) : 0);
    } else {
      const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight);
      const nextRatio = maxScroll > 0 ? Math.min(1, stage.scrollTop / maxScroll) : 0;
      setScrollRatio(nextRatio);
      if (maxScroll > 0 && stage.scrollTop < maxScroll - 4) {
        scrollAtBottomSinceRef.current = null;
      }
    }

    const stageResizing =
      (stage.clientWidth > 0 && Math.abs(stage.clientWidth - stageSize.w) > 1) ||
      (stage.clientHeight > 0 && Math.abs(stage.clientHeight - stageSize.h) > 1);
    syncVisibleBlock(stage, article, !stageResizing && Date.now() > resizeLockUntilRef.current);
  }

  function stepFxlZoom(deltaDir: number) {
    setFxlZoom((prev) => {
      const steps = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5];
      if (prev === 'fit') {
        return deltaDir > 0 ? 1.25 : 0.75;
      }
      const curIdx = steps.findIndex((s) => s >= prev);
      const nextIdx =
        curIdx === -1
          ? deltaDir > 0
            ? steps.length - 1
            : 0
          : Math.max(0, Math.min(steps.length - 1, curIdx + deltaDir));
      return steps[nextIdx];
    });
  }

  function handleWheelPageTurn(e: WheelEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 1 : e.deltaY > 0 ? -1 : 0;
      if (delta !== 0) {
        if (isFixedLayout) {
          stepFxlZoom(delta);
        } else {
          setFontSize((prev) => Math.min(30, Math.max(12, prev + delta)));
        }
      }
      return;
    }
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if (writingMode === 'vertical' && (verticalStepMode === 'line' || e.shiftKey)) {
      if (Math.abs(e.deltaY) > 6) {
        e.preventDefault();
        stepVerticalLines(e.deltaY > 0 ? 1 : -1);
      }
      return;
    }
    if (!isPaginated && writingMode !== 'vertical') {
      const stage = stageRef.current;
      if (!isFixedLayout && stage && chapter?.next_index !== null && chapter && e.deltaY > 18) {
        const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2;
        if (atBottom) {
          const now = Date.now();
          if (scrollAtBottomSinceRef.current === null) {
            scrollAtBottomSinceRef.current = now;
          } else if (now - scrollAtBottomSinceRef.current >= 220) {
            scrollAtBottomSinceRef.current = null;
            void loadChapter(chapter.next_index, 0, null, 'start');
          }
        } else {
          scrollAtBottomSinceRef.current = null;
        }
      }
      return;
    }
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

  function handleStageClick(e: MouseEvent<HTMLDivElement>) {
    if (!isPaginated && !isFixedLayout) return;
    if (writingMode === 'vertical' && verticalStepMode === 'line') return;
    const stage = stageRef.current;
    if (!stage) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('a, button, img, svg, input, pre, summary, [role="button"]')) {
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width < 120) return;
    const ratioX = (e.clientX - rect.left) / rect.width;
    if (ratioX <= 0.14) {
      stepPageOrChapter(writingMode === 'vertical' ? 1 : -1);
    } else if (ratioX >= 0.86) {
      stepPageOrChapter(writingMode === 'vertical' ? -1 : 1);
    }
  }

  async function tryOpenFootnote(
    anchorEl: HTMLAnchorElement,
    targetSpine: number,
    fragPart: string | null,
    mode: 'footnote' | 'xref' = 'footnote',
    trigger: 'click' | 'hover' = 'click',
  ): Promise<boolean> {
    if (!fragPart) return false;
    const label = (anchorEl.textContent ?? '').trim();
    const extractor = mode === 'xref' ? extractXrefPeekHtml : extractFootnoteHtml;
    const show = (source: ParentNode, root: EpubChapterContent['root']): boolean => {
      const noteHtml = extractor(source, fragPart);
      if (!noteHtml) return false;
      // A hover peek resolved after the pointer already left its reference stays closed.
      if (trigger === 'hover' && hoveredReferenceRef.current !== anchorEl) return true;
      const target = source.querySelector(`[id="${CSS.escape(fragPart)}"]`);
      openFootnote(
        {
          label,
          html: noteHtml,
          targetSpine,
          targetFragment: fragPart,
          mode,
          trigger,
          anchorRect: anchorEl.isConnected ? rectOfElement(anchorEl) : null,
          targetHidden: footnoteDisplay === 'popup' && findPopupFootnoteContainer(target) !== null,
          root,
        },
        anchorEl,
      );
      return true;
    };
    if (targetSpine === spineIndex && contentRef.current) {
      return show(contentRef.current, chapter?.root);
    }
    const cached = chapterCacheRef.current.map.get(targetSpine);
    if (cached) {
      const rewritten = rewriteEpubResourceUrls(cached.html, tab.doc_id);
      return show(new DOMParser().parseFromString(rewritten, 'text/html'), cached.root);
    }
    try {
      const targetChapter = await engineClient.epubReadChapter(tab.doc_id, targetSpine);
      cacheChapter(targetChapter);
      const rewritten = rewriteEpubResourceUrls(targetChapter.html, tab.doc_id);
      return show(new DOMParser().parseFromString(rewritten, 'text/html'), targetChapter.root);
    } catch {
      // Fallback to chapter navigation
    }
    return false;
  }

  function handleContentMouseOver(e: MouseEvent<HTMLElement>) {
    if (!book) return;
    const anchorEl = (e.target as HTMLElement | null)?.closest('a');
    if (!anchorEl) return;
    const href = anchorEl.getAttribute('href') ?? '';
    if (!isXrefAnchor(anchorEl, href)) return;
    hoveredReferenceRef.current = anchorEl;
    cancelFootnoteHoverClose();
    if (xrefHoverTimerRef.current !== null) {
      window.clearTimeout(xrefHoverTimerRef.current);
    }
    xrefHoverTimerRef.current = window.setTimeout(() => {
      xrefHoverTimerRef.current = null;
      if (href.startsWith('#ov-epub-link:')) {
        const targetRaw = href.slice('#ov-epub-link:'.length);
        const [pathPart, fragPart] = targetRaw.split('#');
        const targetSpine = book.spine.findIndex(
          (s) => s.href.toLowerCase() === pathPart.toLowerCase(),
        );
        if (targetSpine >= 0 && fragPart) {
          void tryOpenFootnote(anchorEl, targetSpine, fragPart, 'xref', 'hover');
        }
      } else if (href.startsWith('#') && href.length > 1) {
        void tryOpenFootnote(anchorEl, spineIndex, href.slice(1), 'xref', 'hover');
      }
    }, 320);
  }

  function handleContentMouseOut(e: MouseEvent<HTMLElement>) {
    const anchorEl = (e.target as HTMLElement | null)?.closest('a');
    const related = e.relatedTarget as Node | null;
    if (anchorEl && related && anchorEl.contains(related)) return;
    if (xrefHoverTimerRef.current !== null) {
      window.clearTimeout(xrefHoverTimerRef.current);
      xrefHoverTimerRef.current = null;
    }
    if (anchorEl && hoveredReferenceRef.current === anchorEl) {
      hoveredReferenceRef.current = null;
      if (footnote?.trigger === 'hover') scheduleFootnoteHoverClose();
    }
  }

  function handleContentClick(e: MouseEvent<HTMLElement>) {
    const targetEl = e.target as HTMLElement | null;
    if (!targetEl) return;

    const anchorEl = targetEl.closest('a');
    if (anchorEl && book) {
      const href = anchorEl.getAttribute('href') ?? '';
      if (href.startsWith('#ov-epub-link:')) {
        e.preventDefault();
        const targetRaw = href.slice('#ov-epub-link:'.length);
        const [pathPart, fragPart] = targetRaw.split('#');
        const targetSpine = book.spine.findIndex(
          (s) => s.href.toLowerCase() === pathPart.toLowerCase(),
        );
        if (targetSpine >= 0) {
          if (isFootnoteAnchor(anchorEl, href) && fragPart) {
            void tryOpenFootnote(anchorEl, targetSpine, fragPart, 'footnote').then((opened) => {
              if (!opened) navigateWithHistory(targetSpine, 0, fragPart);
            });
          } else if (e.altKey && fragPart) {
            void tryOpenFootnote(anchorEl, targetSpine, fragPart, 'xref').then((opened) => {
              if (!opened) navigateWithHistory(targetSpine, 0, fragPart);
            });
          } else {
            navigateWithHistory(targetSpine, 0, fragPart ?? null);
          }
        }
        return;
      }
      if (href.startsWith('#') && href.length > 1) {
        e.preventDefault();
        const frag = href.slice(1);
        if (isFootnoteAnchor(anchorEl, href)) {
          void tryOpenFootnote(anchorEl, spineIndex, frag, 'footnote').then((opened) => {
            if (!opened) navigateWithHistory(spineIndex, 0, frag);
          });
        } else if (e.altKey) {
          void tryOpenFootnote(anchorEl, spineIndex, frag, 'xref').then((opened) => {
            if (!opened) navigateWithHistory(spineIndex, 0, frag);
          });
        } else {
          navigateWithHistory(spineIndex, 0, frag);
        }
        return;
      }
      // Only intercept <a> when it targets a navigable chapter/external destination;
      // otherwise let nested <img>/<svg> clicks open the image lightbox.
      const isExternalHref = /^(https?:|mailto:|tel:)/i.test(href);
      if (isExternalHref) {
        return;
      }
      const imgInside = targetEl.closest('img');
      if (!imgInside) {
        return;
      }
    }

    const imgEl = targetEl.closest('img');
    if (imgEl) {
      if (imgEl.getAttribute('data-ov-eq-img') !== 'inline') {
        const src = imgEl.getAttribute('src');
        if (src) {
          setLightboxMedia({ kind: 'img', src, alt: imgEl.getAttribute('alt') ?? '' });
        }
      }
      return;
    }
    const svgEl = targetEl.closest('svg');
    if (svgEl && contentRef.current?.contains(svgEl)) {
      setLightboxMedia({
        kind: 'svg',
        html: svgEl.outerHTML,
        alt: svgEl.querySelector('title, desc')?.textContent ?? '',
      });
    }
  }

  function handleContentContextMenu(e: MouseEvent<HTMLElement>) {
    const article = contentRef.current;
    const sel = window.getSelection();
    if (!article || !sel || sel.isCollapsed) return;
    const selectedText = sel.toString().trim();
    if (!selectedText) return;
    if (!article.contains(sel.anchorNode)) return;
    e.preventDefault();
    e.stopPropagation();
    const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const { blockIndex: blk, charOffset } = range
      ? resolveSelectionBlockAndOffset(article, range)
      : { blockIndex, charOffset: 0 };
    setSelectionMenu({
      x: e.clientX,
      y: e.clientY,
      text: selectedText,
      blockIndex: blk,
      charOffset,
    });
  }

  const closeToc = () => {
    setTocOpen(false);
    tocToggleRef.current?.focus({ preventScroll: true });
  };

  function handleTocClick(item: EpubTocItem) {
    navigateWithHistory(item.spine_index, 0, item.fragment);
    if (tocPanelRef.current && getComputedStyle(tocPanelRef.current).position === 'absolute') {
      closeToc();
    }
  }

  const fontStack = computeFontStack(fontFamily);

  const layoutOptions: { id: EpubLayoutMode; key: string }[] = [
    { id: 'scroll', key: 'epub_viewer.layout_scroll' },
    { id: 'single', key: 'epub_viewer.layout_single' },
    { id: 'spread', key: 'epub_viewer.layout_spread' },
  ];

  const publisherClass = styleMode === 'publisher' ? 'ov-epub-publisher' : '';
  // Reader settings consumed by the `ov-epub-reader` layer (index.css) on reflowable articles.
  const readerTextAttrs: Record<`data-${string}`, string | undefined> = {
    'data-ov-reflow': '',
    'data-ov-font': fontStack ? 'override' : undefined,
    'data-ov-footnotes': footnoteDisplay,
    'data-ov-align': textAlign,
    'data-ov-hyphens': hyphens ? 'auto' : 'manual',
    'data-ov-measure': measureWidth,
    'data-ov-spacing': paragraphSpacing,
    'data-ov-weight': fontWeight,
  };
  const readerTextStyle: CSSProperties & Record<string, string | number | undefined> = {
    fontSize: `${fontSize}px`,
    lineHeight: `${lineHeight}`,
    fontFamily: fontStack,
    '--ov-epub-fs': `${fontSize}px`,
    '--ov-epub-lh': `${lineHeight}`,
    ...(fontStack ? { '--ov-epub-font': fontStack } : {}),
  };
  // Right-to-left text in horizontal layouts; page order stays left-to-right for now.
  const contentDir = writingMode === 'horizontal' && textDirection === 'rtl' ? 'rtl' : undefined;
  const isLargeChapterScroll = !isPaginated && (chapter?.html.length ?? 0) >= 350_000;
  const intraChapterProgress = isPaginated
    ? (pageIndex + 1) / Math.max(1, totalPages)
    : scrollRatio;
  const bookProgressPct = book
    ? computeBookProgressPercent(book.spine, spineIndex, intraChapterProgress)
    : 0;

  const handleLoadMoreSearch = () => {
    setSearchMaxHits((prev) => (prev < 1000 ? 1000 : 5000));
  };

  const resetSearchCapAndQuery = (nextQ: string) => {
    setSearchMaxHits(200);
    setSearchQuery(nextQ);
  };

  const locale = i18n.language;
  const chapterProgressLabel = book
    ? t('epub_viewer.chapter_progress', {
        current: formatInteger(locale, spineIndex + 1),
        total: formatInteger(locale, book.spine_count),
      })
    : '';
  const pageIndicatorLabel = t('epub_viewer.page_indicator', {
    current: formatInteger(locale, pageIndex + 1),
    total: formatInteger(locale, totalPages),
  });
  const bookProgressLabel = formatPercent(locale, bookProgressPct);
  const liveLocationLabel = chapter
    ? t('epub_viewer.live_location', { progress: chapterProgressLabel, title: chapter.title })
    : '';

  return (
    <div
      ref={viewerRootRef}
      data-testid="epub-viewer-root"
      className="relative flex min-h-0 flex-1 flex-col"
    >
      {processedCss && <style data-testid="epub-publisher-style">{processedCss}</style>}
      {chapter && book && (
        <div data-testid="epub-live-status" className="sr-only" aria-live="polite">
          {isPaginated
            ? t('epub_viewer.live_location_page', {
                location: liveLocationLabel,
                page: pageIndicatorLabel,
              })
            : liveLocationLabel}
        </div>
      )}

      {searchOpen && (
        <EpubSearchBar
          inputRef={searchInputRef}
          query={searchQuery}
          caseSensitive={searchCaseSensitive}
          wholeWord={searchWholeWord}
          useRegex={searchUseRegex}
          regexInvalid={searchRegexInvalid}
          scope={searchScope}
          searching={searching}
          hitCount={searchHits.length}
          truncated={searchTruncated}
          activeIndex={activeSearchHitIndex}
          onQueryChange={resetSearchCapAndQuery}
          onToggleCaseSensitive={() => {
            setSearchMaxHits(200);
            setSearchCaseSensitive((c) => !c);
          }}
          onToggleWholeWord={() => {
            setSearchMaxHits(200);
            setSearchWholeWord((w) => !w);
          }}
          onToggleRegex={() => {
            setSearchMaxHits(200);
            setSearchUseRegex((r) => !r);
          }}
          onLoadMore={handleLoadMoreSearch}
          onToggleScope={() => {
            setSearchMaxHits(200);
            setSearchScope((s) => (s === 'book' ? 'chapter' : 'book'));
          }}
          onStepHit={(delta) => jumpToSearchHit(activeSearchHitIndex + delta)}
          onOpenResultsSidebar={() => {
            setSidebarTab('search');
            setTocOpen(true);
          }}
          onClose={() => {
            setSearchOpen(false);
            setSearchMaxHits(200);
            setSearchRegexInvalid(false);
            setSearchQuery('');
            setSearchHits([]);
          }}
        />
      )}

      {chapter && loadError && (
        <div
          data-testid="epub-load-error"
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-[var(--ov-border)] bg-[var(--ov-surface)] px-3 py-1.5 text-xs"
        >
          <span className="min-w-0 flex-1 break-words text-[var(--ov-danger)]">
            {loadError.message}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="epub-load-retry"
              onClick={loadError.retry}
              className="rounded border border-[var(--ov-border)] bg-[var(--ov-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--ov-fg)] hover:border-[var(--ov-fg)]"
            >
              {t('app_shell.reload_file')}
            </button>
            <button
              type="button"
              data-testid="epub-load-error-dismiss"
              aria-label={t('epub_viewer.close')}
              onClick={() => setLoadError(null)}
              className="ov-btn-ghost h-5 px-1.5 text-xs"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* On-Demand Edge-Arrow Sidebar (Contents / Bookmarks / Search) + Reading Stage */}
      <div
        className="ov-md-stage relative flex min-h-0 flex-1 overflow-hidden"
        data-side={tocSide}
        data-open={tocOpen && hasSidebar}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && tocPanelRef.current) {
            e.preventDefault();
            e.stopPropagation();
            closeToc();
          }
        }}
      >
        {hasSidebar && (
          <button
            ref={tocToggleRef}
            type="button"
            data-testid="epub-toc-toggle-btn"
            className="ov-md-toc-handle"
            aria-expanded={tocOpen}
            aria-controls={tocOpen ? `epub-toc-${tab.doc_id}` : undefined}
            aria-label={t(tocOpen ? 'epub_viewer.toc_close' : 'epub_viewer.toc_open')}
            title={t(tocOpen ? 'epub_viewer.toc_close' : 'epub_viewer.toc_open')}
            onClick={() => setTocOpen((o) => !o)}
          >
            {(tocSide === 'left') !== tocOpen ? <IconChevronRight /> : <IconChevronLeft />}
          </button>
        )}

        {tocOpen && book && hasSidebar && (
          <EpubTocSidebar
            docId={tab.doc_id}
            book={book}
            fallbackTitle={tab.metadata.title}
            activeSpineIndex={spineIndex}
            activeFragment={activeFragment}
            sidebarTab={sidebarTab}
            onChangeSidebarTab={setSidebarTab}
            bookmarks={bookmarks}
            onAddCurrentBookmark={() => void handleAddBookmark(spineIndex, blockIndex)}
            onSelectBookmark={(bm) => void handleSelectBookmark(bm)}
            onDeleteBookmark={(id) => void handleDeleteBookmark(id)}
            searchHits={searchHits}
            searchTruncated={searchTruncated}
            onLoadMoreSearch={handleLoadMoreSearch}
            activeSearchHitIndex={activeSearchHitIndex}
            onSelectSearchHit={(idx) => jumpToSearchHit(idx)}
            chapterAnchors={chapterAnchors}
            onSelectChapterAnchor={(blk) => {
              navigateWithHistory(spineIndex, blk, null);
              if (tocPanelRef.current && getComputedStyle(tocPanelRef.current).position === 'absolute') {
                closeToc();
              }
            }}
            panelRef={tocPanelRef}
            onSelectToc={handleTocClick}
          />
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {missingAnchorToast && (
            <div
              data-testid="epub-missing-anchor-toast"
              role="status"
              className="border-b border-[var(--ov-border-subtle)] bg-[var(--ov-surface)] px-4 py-1 text-[11px] text-[var(--ov-muted)]"
            >
              {t('epub_viewer.missing_anchor_hint')}
            </div>
          )}
          {chapter && book && (
            <div
              data-testid="epub-running-header"
              className="flex h-6 shrink-0 items-center justify-between gap-3 border-b border-[var(--ov-border-subtle)]/50 px-4 text-[11px] text-[var(--ov-muted)]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium text-[var(--ov-fg)]/80">
                  {book.title && book.title !== chapter.title
                    ? t('epub_viewer.book_chapter_title', {
                        book: book.title,
                        chapter: chapter.title,
                      })
                    : chapter.title}
                </span>
                {chapter.linear === false && (
                  <span
                    data-testid="epub-non-linear-badge"
                    className="shrink-0 rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-surface)] px-1.5 text-[10px]"
                  >
                    {t('epub_viewer.non_linear_badge')}
                  </span>
                )}
              </div>
              <span className="ov-num shrink-0 font-mono text-[10px]">
                {isPaginated
                  ? t('epub_viewer.page_progress_compact', {
                      current: formatInteger(locale, pageIndex + 1),
                      total: formatInteger(locale, totalPages),
                      percent: bookProgressLabel,
                    })
                  : bookProgressLabel}
              </span>
            </div>
          )}

          <div
            className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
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
            onClick={handleStageClick}
            onScroll={handleStageScroll}
            onWheel={handleWheelPageTurn}
            onLoadCapture={() => {
              if (isPaginated) setLayoutTick((n) => n + 1);
            }}
            className={`min-h-0 min-w-0 flex-1 ${
              isPaginated
                ? 'overflow-x-auto overflow-y-hidden'
                : writingMode === 'vertical'
                  ? 'overflow-x-auto overflow-y-hidden'
                  : 'overflow-y-auto overflow-x-hidden'
            }${hidePaginatedScrollbar ? ' ov-scrollbar-none' : ''}${
              chapter && writingMode === 'vertical' && !isFixedLayout ? ' ov-epub-vertical' : ''
            }`}
          >
            {!chapter ? (
              loadError ? (
                <div className="flex min-h-full w-full p-6 text-center text-sm">
                  <div
                    data-testid="epub-load-error"
                    role="alert"
                    className="m-auto flex max-w-md flex-col items-center gap-3"
                  >
                    <p className="break-words text-[var(--ov-danger)]">{loadError.message}</p>
                    <button
                      type="button"
                      data-testid="epub-load-retry"
                      onClick={loadError.retry}
                      className="rounded border border-[var(--ov-border)] bg-[var(--ov-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ov-fg)] hover:border-[var(--ov-fg)]"
                    >
                      {t('app_shell.reload_file')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-[var(--ov-muted)]">
                  {t('epub_viewer.loading')}
                </div>
              )
            ) : isFixedLayout ? (
              chapter.fixed_viewport ? (
                (() => {
                  const [vpW, vpH] = chapter.fixed_viewport;
                  const partnerHtml = fxlSpreadEnabled && fxlPartnerChapter
                    ? wrapEpubChapterHtml(
                        rewriteEpubResourceUrls(fxlPartnerChapter.html, tab.doc_id),
                        fxlPartnerChapter.root,
                      )
                    : null;
                  const hasPair = Boolean(partnerHtml && fxlPartnerChapter);
                  const pairVpW = fxlPartnerChapter?.fixed_viewport?.[0] ?? vpW;
                  const pairVpH = fxlPartnerChapter?.fixed_viewport?.[1] ?? vpH;
                  const totalLogicalW = hasPair ? vpW + pairVpW + 8 : vpW;
                  const totalLogicalH = hasPair ? Math.max(vpH, pairVpH) : vpH;
                  const fitScale = Math.min(
                    Math.max(0.2, (stageSize.w - 32) / Math.max(1, totalLogicalW)),
                    Math.max(0.2, (stageSize.h - 32) / Math.max(1, totalLogicalH)),
                    2.5,
                  );
                  const scale = fxlZoom === 'fit' ? fitScale : fxlZoom;
                  return (
                    <div
                      data-testid={hasPair ? 'epub-fxl-spread' : undefined}
                      className="flex min-h-full min-w-full items-center-safe justify-center-safe gap-2 p-4"
                    >
                      <div
                        data-testid="epub-fxl-canvas"
                        className="relative shrink-0 overflow-hidden rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] shadow-sm"
                        style={{
                          width: `${Math.round(vpW * scale)}px`,
                          height: `${Math.round(vpH * scale)}px`,
                        }}
                      >
                        <article
                          ref={contentRef}
                          data-testid="epub-chapter-article"
                          data-ov-print-root=""
                          lang={book?.language || undefined}
                          onClick={handleContentClick}
                          onContextMenu={handleContentContextMenu}
                          className={`ov-epub-content ov-epub-fixed-layout ${publisherClass}`}
                          style={{
                            width: `${vpW}px`,
                            height: `${vpH}px`,
                            transform: `scale(${scale})`,
                            transformOrigin: 'top left',
                          }}
                          dangerouslySetInnerHTML={{ __html: processedHtml }}
                        />
                      </div>
                      {hasPair && partnerHtml && (
                        <div
                          data-testid="epub-fxl-canvas-partner"
                          className="relative shrink-0 overflow-hidden rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] shadow-sm"
                          style={{
                            width: `${Math.round(pairVpW * scale)}px`,
                            height: `${Math.round(pairVpH * scale)}px`,
                          }}
                        >
                          <article
                            lang={book?.language || undefined}
                            onClick={handleContentClick}
                            className={`ov-epub-content ov-epub-fixed-layout ${publisherClass}`}
                            style={{
                              width: `${pairVpW}px`,
                              height: `${pairVpH}px`,
                              transform: `scale(${scale})`,
                              transformOrigin: 'top left',
                            }}
                            dangerouslySetInnerHTML={{ __html: partnerHtml }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })()
              ) : (
                <article
                  ref={contentRef}
                  data-testid="epub-chapter-article"
                  data-ov-print-root=""
                  lang={book?.language || undefined}
                  onClick={handleContentClick}
                  onContextMenu={handleContentContextMenu}
                  className={`ov-epub-content ov-epub-fixed-layout ${publisherClass} mx-auto flex min-h-full items-center-safe justify-center-safe p-4`}
                  style={
                    {
                      '--ov-page-h': `${Math.max(240, stageSize.h)}px`,
                    } as CSSProperties & Record<string, string | number>
                  }
                  dangerouslySetInnerHTML={{ __html: processedHtml }}
                />
              )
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
                  data-ov-print-root=""
                  lang={book?.language || undefined}
                  data-ov-dir={contentDir}
                  {...readerTextAttrs}
                  onClick={handleContentClick}
                  onMouseOver={handleContentMouseOver}
                  onMouseOut={handleContentMouseOut}
                  onContextMenu={handleContentContextMenu}
                  className={`ov-epub-content ov-epub-paginated ${
                    layout === 'single' ? 'ov-epub-paginated-single' : ''
                  } ${publisherClass}`}
                  style={
                    {
                      ...readerTextStyle,
                      padding: 0,
                      width: `${Math.max(280, stageSize.w)}px`,
                      height: `${paginatedColumnHeight}px`,
                      maxHeight: `${paginatedColumnHeight}px`,
                      boxSizing: 'border-box',
                      columnCount: layout === 'spread' ? 2 : 1,
                      columnGap: `${COLUMN_GAP}px`,
                      columnFill: 'auto',
                      '--ov-page-h': `${paginatedColumnHeight}px`,
                    } as CSSProperties & Record<string, string | number>
                  }
                  dangerouslySetInnerHTML={{ __html: processedHtml }}
                />
              </div>
            ) : isPaginated && writingMode === 'vertical' ? (
              <div
                data-testid="epub-paginated-track"
                className="shrink-0"
                style={{
                  minWidth: verticalStepMode === 'page' && trackWidth ? `${trackWidth}px` : undefined,
                  height: `${Math.max(240, stageSize.h)}px`,
                }}
              >
                <article
                  ref={contentRef}
                  data-testid="epub-chapter-article"
                  data-ov-print-root=""
                  lang={book?.language || undefined}
                  {...readerTextAttrs}
                  onClick={handleContentClick}
                  onMouseOver={handleContentMouseOver}
                  onMouseOut={handleContentMouseOut}
                  onContextMenu={handleContentContextMenu}
                  className={`ov-epub-content ov-epub-vertical ov-epub-paginated ${publisherClass}`}
                  style={
                    {
                      ...readerTextStyle,
                      padding: 0,
                      width: 'fit-content',
                      height: `${Math.max(240, stageSize.h)}px`,
                      maxHeight: `${Math.max(240, stageSize.h)}px`,
                      boxSizing: 'border-box',
                      '--ov-page-h': `${Math.max(240, stageSize.h)}px`,
                    } as CSSProperties & Record<string, string | number>
                  }
                  dangerouslySetInnerHTML={{ __html: processedHtml }}
                />
              </div>
            ) : (
              <>
                <article
                  ref={contentRef}
                  data-testid="epub-chapter-article"
                  data-ov-print-root=""
                  lang={book?.language || undefined}
                  data-ov-dir={contentDir}
                  {...readerTextAttrs}
                  onClick={handleContentClick}
                  onMouseOver={handleContentMouseOver}
                  onMouseOut={handleContentMouseOut}
                  onContextMenu={handleContentContextMenu}
                  className={`ov-epub-content ${publisherClass} ${
                    writingMode === 'vertical' ? 'ov-epub-vertical' : ''
                  } ${isPaginated ? 'ov-epub-paginated' : ''} ${
                    isLargeChapterScroll ? 'ov-epub-large-scroll' : ''
                  } ${
                    !isPaginated && writingMode === 'horizontal' ? 'mx-auto px-9 pb-6 pt-5' : ''
                  }`}
                  style={
                    {
                      ...readerTextStyle,
                      ...(!isPaginated && writingMode === 'horizontal'
                        ? {
                            maxWidth: computeMeasureMaxWidth(measureWidth) ?? 'none',
                            paddingBlock: `${padPx}px`,
                          }
                        : isPaginated
                          ? { padding: 0 }
                          : { padding: `${padPx}px` }),
                      ...(writingMode === 'vertical'
                        ? {
                            width: 'fit-content',
                            height: `${Math.max(240, stageSize.h)}px`,
                            maxHeight: `${Math.max(240, stageSize.h)}px`,
                            boxSizing: 'border-box',
                            '--ov-page-h': `${Math.max(240, stageSize.h)}px`,
                          }
                        : undefined),
                    } as CSSProperties & Record<string, string | number>
                  }
                  dangerouslySetInnerHTML={{ __html: processedHtml }}
                />
                {!isPaginated && writingMode === 'horizontal' && (
                  <div
                    data-testid="epub-scroll-chapter-nav"
                    className="mx-auto flex items-center justify-between gap-3 border-t border-[var(--ov-border-subtle)] px-9 py-4 text-xs"
                    style={{ maxWidth: computeMeasureMaxWidth(measureWidth) ?? 'none' }}
                  >
                    <button
                      type="button"
                      data-testid="epub-scroll-prev-chapter"
                      disabled={chapter.prev_index === null}
                      onClick={() =>
                        chapter.prev_index !== null &&
                        void loadChapter(chapter.prev_index, 0, null, 'start')
                      }
                      className="ov-btn-ghost border border-[var(--ov-border)] px-3 py-1"
                    >
                      ← {t('epub_viewer.prev_chapter')}
                    </button>
                    <button
                      type="button"
                      data-testid="epub-scroll-next-chapter"
                      disabled={chapter.next_index === null}
                      onClick={() =>
                        chapter.next_index !== null &&
                        void loadChapter(chapter.next_index, 0, null, 'start')
                      }
                      className="ov-btn-ghost border border-[var(--ov-border)] px-3 py-1"
                    >
                      {t('epub_viewer.next_chapter')} →
                    </button>
                  </div>
                )}
              </>
            )}
            </div>
          </div>
        </div>
        {splitOpen && book && !isFixedLayout && (
          <EpubSplitPane
            docId={tab.doc_id}
            book={book}
            splitSpineIndex={splitSpineIndex}
            splitFragment={splitFragment}
            mainSpineIndex={spineIndex}
            theme={theme}
            styleMode={styleMode}
            fontSize={fontSize}
            lineHeight={lineHeight}
            fontFamily={fontFamily}
            textAlign={textAlign}
            paragraphSpacing={paragraphSpacing}
            fontWeight={fontWeight}
            loadChapterForSplit={loadChapterForSplit}
            onChangeSplitLocation={(idx, frag) => {
              setSplitSpineIndex(idx);
              setSplitFragment(frag);
            }}
            onSyncFromMain={() => {
              setSplitSpineIndex(spineIndex);
              setSplitFragment(activeFragment);
            }}
            onJumpMainToSplit={() => {
              navigateWithHistory(splitSpineIndex, 0, splitFragment);
            }}
            onClose={() => setSplitOpen(false)}
          />
        )}
      </div>

      {/* Bottom 2px Reading Progress Bar */}
      {book && (
        <div
          data-testid="epub-progress-bar"
          className="h-[2px] w-full shrink-0 bg-[var(--ov-border-subtle)]/40"
          title={bookProgressLabel}
          aria-hidden="true"
        >
          <div
            className="h-full bg-[var(--ov-log-info)] transition-[width] duration-100"
            style={{ width: `${bookProgressPct}%` }}
          />
        </div>
      )}

      {footnote && (
        <EpubFootnotePopover
          footnote={footnote}
          boundsRef={viewerRootRef}
          onJumpToSource={() => {
            const targetSpine = footnote.targetSpine;
            const targetFragment = footnote.targetFragment;
            closeFootnote(false);
            navigateWithHistory(targetSpine, 0, targetFragment);
          }}
          onOpenInSplit={
            book && !isFixedLayout
              ? () => {
                  setSplitSpineIndex(footnote.targetSpine);
                  setSplitFragment(footnote.targetFragment);
                  setSplitOpen(true);
                  closeFootnote(false);
                }
              : undefined
          }
          onNavigateLink={(href, anchorEl) => {
            if (href.startsWith('#ov-epub-link:') && book) {
              const targetRaw = href.slice('#ov-epub-link:'.length);
              const [pathPart, fragPart] = targetRaw.split('#');
              const targetSpine = book.spine.findIndex(
                (s) => s.href.toLowerCase() === pathPart.toLowerCase(),
              );
              if (targetSpine >= 0 && fragPart) {
                void tryOpenFootnote(anchorEl, targetSpine, fragPart);
              }
            } else if (href.startsWith('#') && href.length > 1) {
              void tryOpenFootnote(anchorEl, footnote.targetSpine, href.slice(1));
            }
          }}
          onClose={() => closeFootnote(true)}
          onPointerEnter={footnote.trigger === 'hover' ? cancelFootnoteHoverClose : undefined}
          onPointerLeave={footnote.trigger === 'hover' ? scheduleFootnoteHoverClose : undefined}
        />
      )}

      {lightboxMedia && (
        <EpubImageLightbox media={lightboxMedia} onClose={() => setLightboxMedia(null)} />
      )}

      {book && (
        <EpubPropertiesModal
          open={propertiesOpen}
          docId={tab.doc_id}
          book={book}
          fallbackTitle={tab.metadata.title}
          fileSizeBytes={tab.metadata.size_bytes}
          onClose={() => setPropertiesOpen(false)}
        />
      )}

      <EpubSelectionMenu
        menu={selectionMenu}
        onCopy={(txt) => void navigator.clipboard?.writeText(txt)}
        onCopyCitation={(m) => {
          const title = book?.title || tab.metadata.title;
          const chTitle = chapter?.title || '';
          const cfi = formatEpubCfi(spineIndex, m.blockIndex, m.charOffset);
          void navigator.clipboard?.writeText(
            t('epub_viewer.citation_format', { text: m.text, title, chapter: chTitle, cfi }),
          );
        }}
        onSearchSelection={(txt) => {
          setSearchOpen(true);
          setSearchQuery(txt);
        }}
        onAddBookmark={(m) => {
          void handleAddBookmark(spineIndex, m.blockIndex, m.charOffset, m.text).then(() => {
            setSidebarTab('bookmarks');
            setTocOpen(true);
          });
        }}
        onClose={() => setSelectionMenu(null)}
      />

      {/* Document-Specific Menu Bar Controls */}
      <ViewerMenuControls>
        <div className="ov-segmented">
          <button
            type="button"
            data-testid="epub-nav-back"
            disabled={!history.canGoBack}
            onClick={handleGoBack}
            aria-label={t('epub_viewer.nav_back')}
            title={t('epub_viewer.nav_back')}
            className="ov-seg-item"
          >
            <IconChevronLeft size={12} />
          </button>
          <button
            type="button"
            data-testid="epub-nav-forward"
            disabled={!history.canGoForward}
            onClick={handleGoForward}
            aria-label={t('epub_viewer.nav_forward')}
            title={t('epub_viewer.nav_forward')}
            className="ov-seg-item"
          >
            <IconChevronRight size={12} />
          </button>
        </div>

        <div className="ov-divider" />

        <button
          type="button"
          disabled={!chapter || chapter.prev_index === null}
          onClick={() =>
            chapter?.prev_index !== null &&
            chapter &&
            void loadChapter(chapter.prev_index, 0, null, 'start')
          }
          className="ov-btn-ghost"
        >
          {t('epub_viewer.prev_chapter')}
        </button>
        <button
          type="button"
          disabled={!chapter || chapter.next_index === null}
          onClick={() =>
            chapter?.next_index !== null &&
            chapter &&
            void loadChapter(chapter.next_index, 0, null, 'start')
          }
          className="ov-btn-ghost"
        >
          {t('epub_viewer.next_chapter')}
        </button>

        {(isPaginated || writingMode === 'vertical') && (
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
              {isPaginated && (
                <span className="ov-num px-1.5 font-mono text-[11px] text-[var(--ov-muted)]">
                  {pageIndicatorLabel}
                </span>
              )}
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

        {writingMode === 'vertical' && !isFixedLayout && (
          <>
            <div className="ov-segmented">
              <button
                type="button"
                data-testid="epub-prev-line-btn"
                onClick={() => stepVerticalLines(-1)}
                className="ov-seg-item"
              >
                {t('epub_viewer.prev_line')}
              </button>
              <button
                type="button"
                data-testid="epub-next-line-btn"
                onClick={() => stepVerticalLines(1)}
                className="ov-seg-item"
              >
                {t('epub_viewer.next_line')}
              </button>
            </div>
          </>
        )}

        <div className="ov-divider" />

        {isFixedLayout && (
          <>
            <div className="ov-segmented">
              <button
                type="button"
                data-testid="epub-fxl-zoom-out"
                aria-label={t('epub_viewer.fxl_zoom_out')}
                title={t('epub_viewer.fxl_zoom_out')}
                onClick={() => stepFxlZoom(-1)}
                className="ov-seg-item"
              >
                −
              </button>
              <button
                type="button"
                data-testid="epub-fxl-zoom-fit"
                aria-label={t('epub_viewer.fxl_zoom_fit')}
                title={t('epub_viewer.fxl_zoom_fit')}
                onClick={() => setFxlZoom('fit')}
                className={`ov-seg-item font-mono text-[10px] ${
                  fxlZoom === 'fit' ? 'ov-seg-item-active' : ''
                }`}
              >
                {fxlZoom === 'fit'
                  ? t('epub_viewer.fxl_zoom_fit_short')
                  : formatPercent(locale, fxlZoom * 100)}
              </button>
              <button
                type="button"
                data-testid="epub-fxl-zoom-in"
                aria-label={t('epub_viewer.fxl_zoom_in')}
                title={t('epub_viewer.fxl_zoom_in')}
                onClick={() => stepFxlZoom(1)}
                className="ov-seg-item"
              >
                +
              </button>
            </div>
            <button
              type="button"
              data-testid="epub-fxl-spread-btn"
              onClick={() => setFxlSpreadEnabled((s) => !s)}
              className={`ov-btn-ghost ${fxlSpreadEnabled ? 'ov-btn-ghost-active' : ''}`}
            >
              {t('epub_viewer.fxl_spread_toggle')}
            </button>
          </>
        )}

        {!isFixedLayout && (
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
        )}

        {writingMode === 'vertical' && (
          <>
            {!isFixedLayout && (
              <div className="ov-segmented">
                <button
                  type="button"
                  data-testid="epub-vertical-step-page"
                  onClick={() => handleVerticalStepModeChange('page')}
                  className={`ov-seg-item ${verticalStepMode === 'page' ? 'ov-seg-item-active' : ''}`}
                >
                  {t('epub_viewer.step_by_page')}
                </button>
                <button
                  type="button"
                  data-testid="epub-vertical-step-line"
                  onClick={() => handleVerticalStepModeChange('line')}
                  className={`ov-seg-item ${verticalStepMode === 'line' ? 'ov-seg-item-active' : ''}`}
                >
                  {t('epub_viewer.step_by_line')}
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => handleWritingModeChange('horizontal')}
              className="ov-btn-ghost ov-btn-ghost-active"
            >
              {t('epub_viewer.writing_vertical')}
            </button>
          </>
        )}

        <div className="ov-divider" />

        <button
          type="button"
          data-testid="epub-search-btn"
          onClick={() => {
            setSearchOpen((o) => {
              const next = !o;
              if (next) {
                window.setTimeout(() => {
                  searchInputRef.current?.focus();
                }, 0);
              }
              return next;
            });
          }}
          aria-label={t('epub_viewer.search_toggle')}
          title={t('epub_viewer.search_toggle')}
          className={`ov-btn-ghost ${searchOpen ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconSearch size={13} />
        </button>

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
            <EpubTypographyPopover
              fontSize={fontSize}
              lineHeightIdx={lineHeightIdx}
              marginLevel={marginLevel}
              fontFamily={fontFamily}
              styleMode={styleMode}
              textAlign={textAlign}
              hyphens={hyphens}
              orphanTighten={orphanTighten}
              measureWidth={measureWidth}
              paragraphSpacing={paragraphSpacing}
              fontWeight={fontWeight}
              codeLineNumbers={codeLineNumbers}
              footnoteDisplay={footnoteDisplay}
              writingMode={writingMode}
              verticalStepMode={verticalStepMode}
              onChangeFontSize={setFontSize}
              onCycleLineHeight={() => setLineHeightIdx((i) => (i + 1) % LINE_HEIGHTS.length)}
              onCycleMargin={() => setMarginLevel((m) => (m + 1) % MARGIN_VALUES.length)}
              onChangeFontFamily={setFontFamily}
              onChangeStyleMode={setStyleMode}
              onChangeTextAlign={setTextAlign}
              onToggleHyphens={() => setHyphens((h) => !h)}
              onToggleOrphanTighten={() => setOrphanTighten((v) => !v)}
              onChangeMeasureWidth={setMeasureWidth}
              onChangeParagraphSpacing={setParagraphSpacing}
              onChangeFontWeight={setFontWeight}
              onToggleCodeLineNumbers={() => setCodeLineNumbers((v) => !v)}
              onChangeFootnoteDisplay={isFixedLayout ? undefined : setFootnoteDisplay}
              onChangeWritingMode={handleWritingModeChange}
              onChangeVerticalStepMode={handleVerticalStepModeChange}
            />
          )}
        </div>

        {!isFixedLayout && book && book.spine_count > 0 && (
          <button
            type="button"
            data-testid="epub-split-toggle-btn"
            onClick={() => {
              setSplitOpen((prev) => {
                if (!prev) {
                  setSplitSpineIndex(spineIndex);
                  setSplitFragment(null);
                }
                return !prev;
              });
            }}
            className={`ov-btn-ghost ${splitOpen ? 'ov-btn-ghost-active' : ''}`}
          >
            {t('epub_viewer.split_toggle')}
          </button>
        )}

        <button
          type="button"
          data-testid="epub-print-btn"
          disabled={!chapter}
          onClick={() => printReaderArticle('epub')}
          aria-label={t('epub_viewer.print')}
          title={t('epub_viewer.print')}
          className="ov-btn-ghost"
        >
          <IconPrint size={13} />
        </button>

        <button
          type="button"
          data-testid="epub-properties-btn"
          disabled={!book}
          onClick={() => setPropertiesOpen(true)}
          aria-label={t('epub_viewer.properties_title')}
          title={t('epub_viewer.properties_title')}
          className="ov-btn-ghost"
        >
          <IconInfo size={13} />
        </button>
      </ViewerMenuControls>

      {/* Document-Specific Bottom Status Items */}
      <ViewerStatusItems>
        {book && (
          <>
            <span className="ov-num font-mono text-[11px]">{chapterProgressLabel}</span>
            <span
              data-testid="epub-progress-percent"
              className="ov-num font-mono text-[11px] text-[var(--ov-muted)]"
            >
              {bookProgressLabel}
            </span>
          </>
        )}
      </ViewerStatusItems>
    </div>
  );
}
