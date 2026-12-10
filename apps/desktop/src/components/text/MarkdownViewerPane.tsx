import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { buildMarkdownLocalImageUrl, engineClient } from '../../services/engineClient';
import { useAppStore } from '../../store/appStore';
import { IconChevronLeft, IconChevronRight } from '../Icons';
import { ViewerStatusItems } from '../ShellSlots';
import type { MarkdownWidthMode } from '../../types/text';
import {
  contributeContextMenuItems,
  type ContextMenuContribution,
} from '../../utils/contextMenuContributions';
import { isEditableKeyboardTarget, isModalDialogOpen } from './utils/keyboardGuards';
import { MarkdownTocPanel, type MarkdownTocItem } from './MarkdownTocPanel';
import { resolveMarkdownAnchor } from './utils/markdownAnchors';
import {
  classifyMarkdownLink,
  displayMarkdownLink,
  markdownLinkAddress,
} from './utils/markdownLinks';
import {
  captureReaderAnchor,
  resolveTargetScrollTop,
  sameReaderAnchor,
  scrollTopOfElement,
  type MarkdownReaderAnchor,
  type MarkdownReaderTarget,
} from './utils/markdownPosition';
import {
  buildHeadingIndex,
  buildSourceBlockIndex,
  findActiveHeading,
  measureSourceBlocks,
  type SourceBlockIndex,
} from './utils/blockIndex';
import { printMarkdownArticle } from './utils/markdownPrint';
import {
  REMOTE_IMAGE_ATTR,
  REMOTE_IMAGE_PLACEHOLDER_CLASS,
  REMOTE_IMAGE_STATE_ATTR,
  grantRemoteImageConsent,
  hasRemoteImageConsent,
  isLoadableRemoteImage,
  remoteImageHost,
  type RemoteImageState,
} from './utils/remoteImages';
import { resolveFenceLanguage } from './utils/syntaxHighlight';
import {
  createCodeHighlighter,
  HIGHLIGHTED_ATTR,
  MAX_HIGHLIGHT_CODE_CHARS,
  type CodeHighlighter,
  type PendingCodeBlock,
} from './utils/codeHighlight';

export type { MarkdownTocItem };

/** Upper bound of in-reader search highlights; the search bar shows `N+` once reached. */
export const MD_READER_MAX_HITS = 2000;

/** Dictionary keys for the GitHub alert kinds emitted by the Rust renderer (`data-md-alert-title`). */
const ALERT_TITLE_KEYS: Readonly<Record<string, string>> = {
  note: 'text_viewer.md_alert_note',
  tip: 'text_viewer.md_alert_tip',
  important: 'text_viewer.md_alert_important',
  warning: 'text_viewer.md_alert_warning',
  caution: 'text_viewer.md_alert_caution',
};

const TARGET_FLASH_CLASS = 'ov-md-target-flash';
const TARGET_FLASH_MS = 1600;
/** Reading position is reported once scrolling has settled for this long. */
const POSITION_CAPTURE_DEBOUNCE_MS = 150;
/** How long a restored position is re-applied while images and fonts change the layout. */
const RESTORE_PIN_MS = 3000;
/** Input that means the user takes over the scroll position. */
const USER_SCROLL_INTENT_EVENTS = ['wheel', 'pointerdown', 'touchstart'] as const;
/** Positions kept for jumping back within a document. */
const MAX_JUMP_HISTORY = 50;
/** A heading this close below the top of the viewport counts as the current section. */
const ACTIVE_HEADING_OFFSET_PX = 48;
/** In-reader search runs once typing pauses for this long. */
const READER_SEARCH_DEBOUNCE_MS = 120;

/** Runs `callback` before the next frame (a timer stands in where frames are unavailable). */
function requestFrame(callback: () => void): number {
  return typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame(callback)
    : window.setTimeout(callback, 16);
}

function cancelFrame(handle: number): void {
  if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(handle);
  else window.clearTimeout(handle);
}

/** Cached block and heading lists of one rendered article. */
interface ArticleIndex {
  article: HTMLElement;
  html: string;
  blocks: SourceBlockIndex;
  headings: HTMLElement[];
}

interface MarkdownViewerPaneProps {
  docId: number;
  html: string;
  fontSize: number;
  widthMode: MarkdownWidthMode;
  tocOpen: boolean;
  /** Position applied after each render of `html` and whenever `restoreKey` changes. */
  restoreTarget?: MarkdownReaderTarget | null;
  restoreKey?: number;
  /** Called with the reading position after the user scrolls (debounced). */
  onReaderAnchorChange?: (anchor: MarkdownReaderAnchor) => void;
  /** Receives a function measuring the live position (`null` while a restore is pinned). */
  readerProbeRef?: MutableRefObject<(() => MarkdownReaderAnchor | null) | null>;
  /** Resource URI of this document; relative links resolve against it. */
  docUri?: string;
  /** Opens a linked local file in a tab, jumping to `fragment` once it is rendered. */
  onOpenUri?: (uri: string, options?: { fragment?: string | null }) => void;
  /** Shows a linked local folder in the file manager. */
  onRevealUri?: (uri: string) => void;
  /** Opens the find bar on the given text. */
  onFindText?: (text: string) => void;
  searchQuery?: string;
  caseSensitive?: boolean;
  useRegex?: boolean;
  readerHitIndex?: number;
  onTocChange: (open: boolean) => void;
  onAdjustFontSize: (step: -1 | 1) => void;
  onSwitchToSource?: () => void;
  onReaderSearchCountChange?: (count: number) => void;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unwrapSearchMarks(root: HTMLElement) {
  const parents = new Set<Node>();
  for (const mark of Array.from(root.querySelectorAll('mark.ov-md-hit'))) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark);
    parents.add(parent);
  }
  // Once per parent: merging text nodes walks the whole parent.
  for (const parent of parents) parent.normalize();
}

/** Subtrees search never looks into: UI added by the reader, and formulas (a <mark> inside
 *  MathML would break the formula's layout). */
const SEARCH_SKIP_SELECTOR = '.ov-md-code-header, button, math';

function applySearchMarks(
  root: HTMLElement,
  query: string,
  caseSensitive: boolean,
  useRegex: boolean,
): HTMLElement[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  let re: RegExp;
  try {
    re = new RegExp(useRegex ? trimmed : escapeRegExp(trimmed), caseSensitive ? 'g' : 'gi');
  } catch {
    return [];
  }

  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          return (node as Element).matches(SEARCH_SKIP_SELECTOR)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP;
        }
        return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    },
  );

  const marks: HTMLElement[] = [];
  // Each text node is replaced only after the walker has moved past it; the walk stops at the
  // highlight cap.
  let node = walker.nextNode() as Text | null;
  while (node && marks.length < MD_READER_MAX_HITS) {
    const next = walker.nextNode() as Text | null;
    const text = node.nodeValue ?? '';
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    let last = 0;
    let frag: DocumentFragment | null = null;

    while ((m = re.exec(text)) !== null && marks.length < MD_READER_MAX_HITS) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      if (!frag) frag = document.createDocumentFragment();
      if (m.index > last) {
        frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      }
      const mark = document.createElement('mark');
      mark.className = 'ov-md-hit';
      mark.setAttribute('data-testid', 'md-search-hit');
      mark.textContent = m[0];
      frag.appendChild(mark);
      marks.push(mark);
      last = m.index + m[0].length;
    }

    if (frag && node.parentNode) {
      if (last < text.length) {
        frag.appendChild(document.createTextNode(text.slice(last)));
      }
      node.parentNode.replaceChild(frag, node);
    }
    node = next;
  }

  return marks;
}

export function MarkdownViewerPane({
  docId,
  html,
  fontSize,
  widthMode,
  tocOpen,
  restoreTarget = null,
  restoreKey = 0,
  onReaderAnchorChange,
  readerProbeRef,
  docUri = '',
  onOpenUri,
  onRevealUri,
  onFindText,
  searchQuery = '',
  caseSensitive = false,
  useRegex = false,
  readerHitIndex = 0,
  onTocChange,
  onAdjustFontSize,
  onSwitchToSource,
  onReaderSearchCountChange,
}: MarkdownViewerPaneProps) {
  const { t } = useTranslation('common');
  const tocSide = useAppStore((s) => s.tocSide);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const searchMarksRef = useRef<HTMLElement[]>([]);
  // True while a restored position is being held against layout changes.
  const pinningRef = useRef(false);
  const captureTimerRef = useRef<number | null>(null);
  const restoreTargetRef = useRef(restoreTarget);
  restoreTargetRef.current = restoreTarget;
  const onReaderAnchorChangeRef = useRef(onReaderAnchorChange);
  onReaderAnchorChangeRef.current = onReaderAnchorChange;
  const htmlRef = useRef(html);
  htmlRef.current = html;
  const articleIndexRef = useRef<ArticleIndex | null>(null);
  const codeHighlighterRef = useRef<CodeHighlighter | null>(null);
  // Scroll indicators (progress, current outline entry) update at most once per frame.
  const scrollFrameRef = useRef(0);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const progressFillRef = useRef<HTMLDivElement | null>(null);

  const [tocItems, setTocItems] = useState<MarkdownTocItem[]>([]);
  const tocItemsRef = useRef(tocItems);
  tocItemsRef.current = tocItems;
  const [tocFilter, setTocFilter] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [isTruncatedLarge, setIsTruncatedLarge] = useState(false);
  const [previewLineCount, setPreviewLineCount] = useState(2000);
  const [lightboxImg, setLightboxImg] = useState<{ src: string; alt: string } | null>(null);
  const [remoteImageCount, setRemoteImageCount] = useState(0);
  // Consent lives outside React (per document opening); this re-renders after granting it.
  const [, setRemoteConsentTick] = useState(0);
  const remoteImagesAllowed = hasRemoteImageConsent(docId);

  const copyLabel = t('text_viewer.md_copy_code');
  const copiedLabel = t('text_viewer.json_copied');
  const plainTextLabel = t('text_viewer.md_code_plain_text');
  const footnotesLabel = t('text_viewer.md_footnotes_title');
  const backrefLabel = t('text_viewer.md_footnote_backref');
  const mathErrorLabel = t('text_viewer.md_math_error_title');
  const alertTitles: Record<string, string> = Object.fromEntries(
    Object.entries(ALERT_TITLE_KEYS).map(([kind, key]) => [kind, t(key)]),
  );
  // Primitive dependency so hydration only re-runs when a resolved title actually changes.
  const alertTitlesSignature = Object.values(alertTitles).join('\u0000');

  const docUriRef = useRef(docUri);
  docUriRef.current = docUri;
  const onOpenUriRef = useRef(onOpenUri);
  onOpenUriRef.current = onOpenUri;
  const onRevealUriRef = useRef(onRevealUri);
  onRevealUriRef.current = onRevealUri;
  // In-document jump history for Alt+Left / Alt+Right and the mouse back / forward buttons.
  const historyRef = useRef<{ back: MarkdownReaderAnchor[]; forward: MarkdownReaderAnchor[] }>({
    back: [],
    forward: [],
  });
  const [hoverHref, setHoverHref] = useState<string | null>(null);
  // Follows a link as a click would; set up with the article's link handling.
  const followLinkRef = useRef<(href: string) => void>(() => {});

  /**
   * Block and heading lists of the rendered article, built once per HTML (and again after a
   * `<details>` opens or closes, which hides or shows blocks).
   */
  const getArticleIndex = useCallback((): ArticleIndex | null => {
    const article = articleRef.current;
    if (!article) return null;
    const cached = articleIndexRef.current;
    if (cached && cached.article === article && cached.html === htmlRef.current) return cached;
    const next: ArticleIndex = {
      article,
      html: htmlRef.current,
      blocks: buildSourceBlockIndex(article),
      headings: buildHeadingIndex(article),
    };
    articleIndexRef.current = next;
    return next;
  }, []);

  /** Live reading position, or `null` when the article is not laid out. */
  const measureAnchor = useCallback((): MarkdownReaderAnchor | null => {
    const scroller = scrollRef.current;
    const article = articleRef.current;
    const index = getArticleIndex();
    if (!scroller || !article || !article.isConnected || !index) return null;
    return captureReaderAnchor(measureSourceBlocks(index.blocks, scroller), scroller.scrollTop);
  }, [getArticleIndex]);

  /** Records the current position before an in-document jump, so it can be returned to. */
  const rememberPosition = useCallback(() => {
    const here = measureAnchor();
    if (!here) return;
    const history = historyRef.current;
    history.back.push(here);
    if (history.back.length > MAX_JUMP_HISTORY) history.back.shift();
    history.forward = [];
  }, [measureAnchor]);

  /** Steps back (-1) or forward (1) through the jump history; false when there is nothing. */
  const stepHistory = useCallback(
    (direction: -1 | 1): boolean => {
      const scroller = scrollRef.current;
      const index = getArticleIndex();
      if (!scroller || !index) return false;
      const history = historyRef.current;
      const [from, to] =
        direction < 0 ? [history.back, history.forward] : [history.forward, history.back];
      const destination = from.pop();
      if (!destination) return false;
      const here = measureAnchor();
      if (here) to.push(here);
      const top = resolveTargetScrollTop(measureSourceBlocks(index.blocks, scroller), {
        kind: 'anchor',
        anchor: destination,
      });
      if (top !== null) scroller.scrollTop = top;
      return true;
    },
    [getArticleIndex, measureAnchor],
  );

  /** Reading progress bar, written directly: it changes on every scrolled frame. */
  const setProgress = useCallback((pct: number) => {
    if (progressBarRef.current) progressBarRef.current.title = `${pct}%`;
    if (progressFillRef.current) progressFillRef.current.style.width = `${pct}%`;
  }, []);

  /** Selects the article text only (not the outline, toolbar or the rest of the app). */
  const selectArticle = useCallback(() => {
    const article = articleRef.current;
    const selection = window.getSelection();
    if (!article || !selection) return;
    const range = document.createRange();
    range.selectNodeContents(article);
    selection.removeAllRanges();
    selection.addRange(range);
  }, []);

  useEffect(() => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    let pixels = 0;
    let lastTime = 0;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
          Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
        pixels = 0;
        return;
      }
      // Handle zoom here, including at the size limits, before WebView2 can zoom the shell.
      event.preventDefault();
      if (event.deltaMode === WheelEvent.DOM_DELTA_PIXEL) {
        // Smooth wheels may send a burst of tiny deltas for a single notch.
        if (pixels * event.deltaY < 0 || event.timeStamp - lastTime > 250) pixels = 0;
        pixels += event.deltaY;
        lastTime = event.timeStamp;
        if (Math.abs(pixels) < 24) return;
      }
      pixels = 0;
      onAdjustFontSize(event.deltaY < 0 ? 1 : -1);
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, [docId, onAdjustFontSize]);

  // Dismiss image lightbox on Escape (capture phase so underlying search bar stays open)
  useEffect(() => {
    if (!lightboxImg) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setLightboxImg(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [lightboxImg]);

  useEffect(() => {
    const article = articleRef.current;
    if (!article) {
      setTocItems([]);
      return;
    }

    // Check large-Markdown truncation marker and read the actual rendered line count
    const truncEl = article.querySelector('[data-md-truncated="true"]');
    setIsTruncatedLarge(Boolean(truncEl));
    const reportedLines = truncEl ? Number(truncEl.getAttribute('data-md-preview-lines')) : NaN;
    setPreviewLineCount(
      Number.isFinite(reportedLines) && reportedLines > 0 ? reportedLines : 2000,
    );

    // 1. Collect headings for TOC navigation. Raw HTML headings without an id (or repeating one)
    //    get their own `ov-md-rawh-*` id: the renderer numbers only Markdown headings
    //    (`ov-md-h-*`), so reusing that scheme here would give two headings the same id.
    const headings = Array.from(article.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    const nextToc: MarkdownTocItem[] = [];
    const seenIds = new Set<string>();
    headings.forEach((el, idx) => {
      if (!el.id || seenIds.has(el.id)) el.id = `ov-md-rawh-${idx}`;
      const id = el.id;
      seenIds.add(id);
      const level = Number(el.tagName.slice(1)) || 1;
      const text = (el.textContent ?? '').trim();
      if (text) {
        nextToc.push({ id, level, text });
      }
    });
    setTocItems(nextToc);
    setActiveId(nextToc[0]?.id ?? null);
    setProgress(0);

    if (html) {
      // Opened as Markdown: the status bar shows the time from opening to this first page.
      const store = useAppStore.getState();
      const openedAt = store.consumeDocStartPerf(docId);
      if (openedAt !== undefined) {
        store.updateTabOpenMs(docId, Math.max(1, Math.round(performance.now() - openedAt)));
      }
    }

    // Opening or closing a <details> shows or hides blocks: the cached lists are rebuilt.
    articleIndexRef.current = null;
    const onToggle = () => {
      articleIndexRef.current = null;
    };
    // `toggle` does not bubble.
    article.addEventListener('toggle', onToggle, true);

    // 2. Hydrate local relative images & attach click-to-lightbox
    const cleanups: Array<() => void> = [
      () => article.removeEventListener('toggle', onToggle, true),
    ];
    const imgs = Array.from(article.querySelectorAll('img'));
    for (const img of imgs) {
      const rawSrc = img.getAttribute('src') ?? '';
      if (rawSrc.startsWith('omniview-md-rel://')) {
        // Keep the path as written, so the image can be opened as a file of its own.
        img.setAttribute('data-md-src', rawSrc.slice('omniview-md-rel://'.length));
        img.setAttribute('src', buildMarkdownLocalImageUrl(docId, rawSrc));
      }
      const onImgClick = () => {
        const resolved = img.getAttribute('src') ?? '';
        if (resolved) {
          setLightboxImg({ src: resolved, alt: img.getAttribute('alt') ?? '' });
        }
      };
      img.addEventListener('click', onImgClick);
      cleanups.push(() => img.removeEventListener('click', onImgClick));
    }

    // 3. Wrap wide tables for clean horizontal scroll
    const tables = Array.from(article.querySelectorAll('table'));
    for (const table of tables) {
      if (table.parentElement?.classList.contains('ov-md-table-wrap')) continue;
      const wrap = document.createElement('div');
      wrap.className = 'ov-md-table-wrap';
      table.parentNode?.insertBefore(wrap, table);
      wrap.appendChild(table);
    }

    // 4. Enhance fenced code blocks with dedicated header bar (language badge + copy button) and
    //    syntax highlighting, which is done lazily as blocks come into view (see codeHighlight).
    //    A re-run (e.g. after a UI language change) keeps the existing header and only refreshes
    //    its labels.
    const toHighlight: PendingCodeBlock[] = [];
    const preBlocks = Array.from(article.querySelectorAll('pre'));
    for (const pre of preBlocks) {
      const code = pre.querySelector('code');
      if (!code) continue;
      const rawCode = code.textContent ?? '';

      const langClass = Array.from(code.classList).find((c) => c.startsWith('language-'));
      const langHint = langClass ? langClass.slice('language-'.length) : '';
      const synLang = langHint ? resolveFenceLanguage(langHint) : null;
      if (synLang && rawCode.length <= MAX_HIGHLIGHT_CODE_CHARS && !code.hasAttribute(HIGHLIGHTED_ATTR)) {
        toHighlight.push({ pre, code, language: synLang });
      }

      const existingWrap = pre.parentElement?.classList.contains('ov-md-code-wrap')
        ? pre.parentElement
        : null;
      let header = existingWrap
        ? Array.from(existingWrap.children).find((el) =>
            el.classList.contains('ov-md-code-header'),
          ) ?? null
        : null;

      if (!header) {
        header = document.createElement('div');
        header.className = 'ov-md-code-header';

        const newBadge = document.createElement('span');
        newBadge.setAttribute('data-testid', 'md-code-lang-badge');
        newBadge.className = 'font-mono uppercase tracking-wider text-[10px]';

        const newBtn = document.createElement('button');
        newBtn.type = 'button';
        newBtn.setAttribute('data-testid', 'md-code-copy-btn');
        newBtn.className = 'ov-btn-ghost h-5 px-2 font-sans text-[10px] text-[var(--ov-fg)]';

        header.appendChild(newBadge);
        header.appendChild(newBtn);

        if (pre.parentNode) {
          const wrap = document.createElement('div');
          wrap.className = 'ov-md-code-wrap';
          pre.parentNode.insertBefore(wrap, pre);
          wrap.appendChild(header);
          wrap.appendChild(pre);
        }
      }

      const langBadge = header.querySelector('[data-testid="md-code-lang-badge"]');
      if (langBadge) langBadge.textContent = langHint || plainTextLabel;
      const btn = header.querySelector<HTMLButtonElement>('[data-testid="md-code-copy-btn"]');
      if (!btn) continue;
      btn.textContent = copyLabel;

      let timer: number | null = null;
      const onClick = () => {
        void navigator.clipboard?.writeText(rawCode);
        btn.textContent = copiedLabel;
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          btn.textContent = copyLabel;
          timer = null;
        }, 1200);
      };
      btn.addEventListener('click', onClick);

      cleanups.push(() => {
        if (timer !== null) window.clearTimeout(timer);
        btn.removeEventListener('click', onClick);
      });
    }
    const highlighter = createCodeHighlighter(toHighlight, scrollRef.current);
    codeHighlighterRef.current = highlighter;
    // Printing shows every block: highlight the ones not scrolled to yet.
    const onBeforePrint = () => highlighter.highlightAll();
    window.addEventListener('beforeprint', onBeforePrint);
    cleanups.push(() => {
      window.removeEventListener('beforeprint', onBeforePrint);
      highlighter.dispose();
      if (codeHighlighterRef.current === highlighter) codeHighlighterRef.current = null;
    });

    // 5. Localize labels for structure-only renderer output (alert titles, footnote section and back-links)
    for (const title of Array.from(article.querySelectorAll<HTMLElement>('[data-md-alert-title]'))) {
      const label = alertTitles[title.dataset.mdAlertTitle ?? ''];
      if (label) title.textContent = label;
    }
    for (const section of Array.from(article.querySelectorAll('.ov-md-footnotes'))) {
      section.setAttribute('aria-label', footnotesLabel);
    }
    for (const backref of Array.from(article.querySelectorAll('[data-md-fn-backref]'))) {
      backref.setAttribute('aria-label', backrefLabel);
      backref.setAttribute('title', backrefLabel);
    }
    for (const failed of Array.from(article.querySelectorAll('[data-md-math-error]'))) {
      failed.setAttribute('title', mathErrorLabel);
    }

    // 6. Links. `#fragment` links (headings by id or GitHub slug, footnotes, back-links) scroll
    //    here and can be stepped back; links to local files open as tabs and folders in the file
    //    manager. No link ever changes the WebView location (the shell opens web links).
    let flashed: Element | null = null;
    let flashTimer: number | null = null;
    const clearFlash = () => {
      if (flashTimer !== null) window.clearTimeout(flashTimer);
      flashTimer = null;
      flashed?.classList.remove(TARGET_FLASH_CLASS);
      flashed = null;
    };
    const jumpToFragment = (href: string) => {
      const found = resolveMarkdownAnchor(article, href);
      if (!found) return;
      // An equation id sits on its number cell; show and flash the whole equation row.
      const dest: Element = (found.closest('math') ? found.closest('mtr') : null) ?? found;
      rememberPosition();
      const isHeading = /^H[1-6]$/.test(dest.tagName);
      if (isHeading) setActiveId(dest.id);
      if (typeof dest.scrollIntoView === 'function') {
        dest.scrollIntoView({ behavior: 'smooth', block: isHeading ? 'start' : 'center' });
      }
      if (!isHeading) {
        // Footnotes often sit at the very bottom where scrolling cannot bring them to the top.
        clearFlash();
        dest.classList.add(TARGET_FLASH_CLASS);
        flashed = dest;
        flashTimer = window.setTimeout(clearFlash, TARGET_FLASH_MS);
      }
    };
    followLinkRef.current = (href: string) => {
      const target = classifyMarkdownLink(href, docUriRef.current);
      switch (target.kind) {
        case 'fragment':
          jumpToFragment(target.href);
          break;
        case 'document':
          onOpenUriRef.current?.(target.uri, { fragment: target.fragment });
          break;
        case 'directory':
          onRevealUriRef.current?.(target.uri);
          break;
        case 'external':
          void engineClient.openExternalUrl(target.url);
          break;
        default:
          break;
      }
    };
    const onArticleClick = (e: MouseEvent) => {
      // Middle-click follows a link too (a new tab is where it opens anyway).
      if (e.type === 'auxclick' && e.button !== 1) return;
      const target = e.target as Element | null;
      const anchor = target?.closest?.('a');
      if (!anchor || !article.contains(anchor)) return;
      e.preventDefault();
      const href = anchor.getAttribute('href') ?? '';
      // Web links were already opened by the app shell, which stops their propagation.
      if (classifyMarkdownLink(href, docUriRef.current).kind === 'external') return;
      followLinkRef.current(href);
    };
    article.addEventListener('click', onArticleClick);
    article.addEventListener('auxclick', onArticleClick);
    cleanups.push(() => {
      article.removeEventListener('click', onArticleClick);
      article.removeEventListener('auxclick', onArticleClick);
      clearFlash();
    });

    return () => {
      for (const fn of cleanups) fn();
    };
    // `alertTitles` is covered by `alertTitlesSignature`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    docId,
    html,
    copyLabel,
    copiedLabel,
    plainTextLabel,
    footnotesLabel,
    backrefLabel,
    mathErrorLabel,
    alertTitlesSignature,
    rememberPosition,
    setProgress,
  ]);

  // Remote images: a placeholder each until the reader opts in, then `https:` images load.
  useEffect(() => {
    const article = articleRef.current;
    if (!article) {
      setRemoteImageCount(0);
      return;
    }
    const images = Array.from(
      article.querySelectorAll<HTMLImageElement>(`img[${REMOTE_IMAGE_ATTR}]`),
    );
    setRemoteImageCount(images.length);
    const cleanups: Array<() => void> = [];
    for (const img of images) {
      const url = img.getAttribute(REMOTE_IMAGE_ATTR) ?? '';
      const host = remoteImageHost(url);
      const existing = img.previousElementSibling;
      const placeholder =
        existing instanceof HTMLElement && existing.classList.contains(REMOTE_IMAGE_PLACEHOLDER_CLASS)
          ? existing
          : document.createElement('span');
      if (placeholder !== existing) {
        placeholder.className = REMOTE_IMAGE_PLACEHOLDER_CLASS;
        placeholder.setAttribute('data-testid', 'md-remote-image');
        img.parentNode?.insertBefore(placeholder, img);
      }
      placeholder.textContent = img.getAttribute('alt') || host;
      const setState = (state: RemoteImageState) => {
        img.setAttribute(REMOTE_IMAGE_STATE_ATTR, state);
        placeholder.dataset.state = state;
        const titleKey =
          state === 'failed'
            ? 'text_viewer.md_remote_image_failed_title'
            : state === 'insecure'
              ? 'text_viewer.md_remote_image_insecure_title'
              : 'text_viewer.md_remote_image_blocked_title';
        placeholder.title = t(titleKey, { host });
      };

      if (!remoteImagesAllowed) {
        setState('blocked');
        continue;
      }
      if (!isLoadableRemoteImage(url)) {
        setState('insecure');
        continue;
      }
      const previous = img.getAttribute(REMOTE_IMAGE_STATE_ATTR);
      if (previous === 'loaded' || previous === 'failed') {
        setState(previous);
        continue;
      }
      const onLoad = () => setState('loaded');
      const onError = () => {
        img.removeAttribute('src');
        setState('failed');
      };
      img.addEventListener('load', onLoad);
      img.addEventListener('error', onError);
      cleanups.push(() => {
        img.removeEventListener('load', onLoad);
        img.removeEventListener('error', onError);
      });
      setState('loading');
      if (img.getAttribute('src') !== url) {
        img.setAttribute('src', url);
      } else if (img.complete) {
        // Finished while this effect was being re-run.
        setState(img.naturalWidth > 0 ? 'loaded' : 'failed');
      }
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [docId, html, remoteImagesAllowed, t]);

  const handleLoadRemoteImages = useCallback(() => {
    grantRemoteImageConsent(docId);
    setRemoteConsentTick((n) => n + 1);
  }, [docId]);

  const onReaderSearchCountChangeRef = useRef(onReaderSearchCountChange);
  onReaderSearchCountChangeRef.current = onReaderSearchCountChange;
  const readerHitIndexRef = useRef(readerHitIndex);
  readerHitIndexRef.current = readerHitIndex;
  const activeMarkRef = useRef<HTMLElement | null>(null);
  const lastSearchedHtmlRef = useRef<string | null>(null);

  /** Marks search hit `index` (wrapping around) as the active one, optionally scrolling to it. */
  const activateHit = useCallback((index: number, scroll: boolean) => {
    activeMarkRef.current?.classList.remove('ov-md-hit-active');
    activeMarkRef.current = null;
    const marks = searchMarksRef.current;
    if (marks.length === 0) return;
    const mark = marks[((index % marks.length) + marks.length) % marks.length];
    mark.classList.add('ov-md-hit-active');
    activeMarkRef.current = mark;
    if (scroll && typeof mark.scrollIntoView === 'function') {
      mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, []);

  // In-reader search highlights: right away for new HTML, once typing pauses for a new query.
  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    const run = () => {
      unwrapSearchMarks(article);
      activeMarkRef.current = null;
      const marks = applySearchMarks(article, searchQuery, caseSensitive, useRegex);
      searchMarksRef.current = marks;
      onReaderSearchCountChangeRef.current?.(marks.length);
      activateHit(readerHitIndexRef.current, true);
      codeHighlighterRef.current?.retryAfterSearch();
    };
    const htmlChanged = lastSearchedHtmlRef.current !== html;
    lastSearchedHtmlRef.current = html;
    if (htmlChanged) {
      run();
      return;
    }
    const timer = window.setTimeout(run, READER_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [html, searchQuery, caseSensitive, useRegex, activateHit]);

  // Stepping through hits.
  useEffect(() => {
    activateHit(readerHitIndex, true);
  }, [readerHitIndex, activateHit]);

  const flushPendingCapture = useCallback(() => {
    if (captureTimerRef.current === null) return;
    window.clearTimeout(captureTimerRef.current);
    captureTimerRef.current = null;
    const anchor = measureAnchor();
    if (anchor) onReaderAnchorChangeRef.current?.(anchor);
  }, [measureAnchor]);

  // A position still waiting for its debounce is measured before the DOM goes away.
  useLayoutEffect(() => flushPendingCapture, [flushPendingCapture]);

  useEffect(() => {
    if (!readerProbeRef) return;
    // While a restore is pinned the user has not moved: the restored target stays valid.
    const probe = () => (pinningRef.current ? null : measureAnchor());
    readerProbeRef.current = probe;
    return () => {
      if (readerProbeRef.current === probe) readerProbeRef.current = null;
    };
  }, [readerProbeRef, measureAnchor]);

  // Restore the reading position after each render and on request, and keep it while images,
  // fonts or the window change the layout, until the user takes over or RESTORE_PIN_MS pass.
  useEffect(() => {
    const scroller = scrollRef.current;
    const article = articleRef.current;
    const target = restoreTargetRef.current;
    if (!scroller || !article || !target || !html) return;

    let active = true;
    let appliedTop: number | null = null;
    let timer = 0;
    let observer: ResizeObserver | null = null;
    // Layout changes arrive in bursts (many images, one resize each): the first one in a frame
    // is applied right away, the rest once at the next frame.
    let frame = 0;
    let appliedThisFrame = false;
    let reported: MarkdownReaderAnchor | null = null;
    const stage = stageRef.current;

    const apply = () => {
      const index = getArticleIndex();
      if (!index) return;
      let top: number | null;
      if (target.kind === 'fragment') {
        const dest = resolveMarkdownAnchor(article, target.href);
        top = dest ? scrollTopOfElement(dest, scroller) : null;
      } else {
        top = resolveTargetScrollTop(measureSourceBlocks(index.blocks, scroller), target);
      }
      if (top === null) return;
      scroller.scrollTop = top;
      appliedTop = scroller.scrollTop;
      if (target.kind === 'fragment') {
        // Arriving at a linked spot is a navigation: it becomes the reading position.
        const reached = captureReaderAnchor(measureSourceBlocks(index.blocks, scroller), appliedTop);
        if (reached && !sameReaderAnchor(reached, reported)) {
          reported = reached;
          onReaderAnchorChangeRef.current?.(reached);
        }
      }
    };
    const stop = () => {
      if (!active) return;
      active = false;
      pinningRef.current = false;
      window.clearTimeout(timer);
      if (frame) cancelFrame(frame);
      observer?.disconnect();
      article.removeEventListener('load', reapply, true);
      for (const type of USER_SCROLL_INTENT_EVENTS) stage?.removeEventListener(type, stop, true);
      window.removeEventListener('keydown', stop, true);
    };
    const reapplyNow = () => {
      if (!active) return;
      // Something else moved the view (search hit, outline, scroll anchoring): leave it there.
      if (appliedTop !== null && Math.abs(scroller.scrollTop - appliedTop) > 2) {
        stop();
        return;
      }
      apply();
    };
    function reapply() {
      if (!active) return;
      if (appliedThisFrame) {
        if (!frame) {
          frame = requestFrame(() => {
            frame = 0;
            appliedThisFrame = false;
            reapplyNow();
          });
        }
        return;
      }
      appliedThisFrame = true;
      reapplyNow();
      if (!frame) {
        frame = requestFrame(() => {
          frame = 0;
          appliedThisFrame = false;
        });
      }
    }

    pinningRef.current = true;
    apply();
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(reapply);
      observer.observe(article);
    }
    // `load` does not bubble; images report it in the capture phase.
    article.addEventListener('load', reapply, true);
    for (const type of USER_SCROLL_INTENT_EVENTS) {
      stage?.addEventListener(type, stop, { capture: true, passive: true });
    }
    window.addEventListener('keydown', stop, true);
    timer = window.setTimeout(stop, RESTORE_PIN_MS);
    return stop;
  }, [html, restoreKey, getArticleIndex]);

  // Reader shortcuts: Alt+Left / Alt+Right step through jumps, Ctrl+A selects the article only
  // and Ctrl+P prints it. The mouse back / forward buttons step too. All of them are kept from
  // the WebView, whose defaults would navigate, select or print the whole app.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableKeyboardTarget(e) || isModalDialogOpen()) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.altKey && !mod && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        stepHistory(e.key === 'ArrowLeft' ? -1 : 1);
      } else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selectArticle();
      } else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        printMarkdownArticle();
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      stepHistory(e.button === 3 ? -1 : 1);
    };
    // The browser would act on the button press itself as well.
    const swallowSideButton = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('mousedown', swallowSideButton);
    window.addEventListener('auxclick', swallowSideButton);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('mousedown', swallowSideButton);
      window.removeEventListener('auxclick', swallowSideButton);
    };
  }, [selectArticle, stepHistory]);

  // Link target shown in the status bar while the pointer is over a link.
  const handleArticleMouseOver = (e: ReactMouseEvent<HTMLElement>) => {
    const anchor = (e.target as Element | null)?.closest?.('a[href]');
    const href = anchor?.getAttribute('href') ?? '';
    const target = href ? classifyMarkdownLink(href, docUri) : null;
    setHoverHref(target && target.kind !== 'unsupported' ? displayMarkdownLink(href) : null);
  };

  // Reader entries for the shell's context menu, which lists them above its file actions.
  const handleReaderContextMenu = (e: ReactMouseEvent<HTMLElement>) => {
    const target = e.target as Element | null;
    const article = articleRef.current;
    const selectedText = window.getSelection()?.toString() ?? '';
    const selection = selectedText.trim();
    const link = target?.closest?.('a[href]');
    const linkHref = link && article?.contains(link) ? link.getAttribute('href') : null;
    const followable =
      linkHref !== null && classifyMarkdownLink(linkHref, docUri).kind !== 'unsupported';
    const imageSrc = target?.closest?.('img[data-md-src]')?.getAttribute('data-md-src') ?? null;
    const formula = target?.closest?.('[data-md-tex]');
    const formulaTex = formula && article?.contains(formula) ? formula.getAttribute('data-md-tex') : null;
    const writeClipboard = (text: string) => void navigator.clipboard?.writeText(text);

    const items: ContextMenuContribution[] = [];
    if (selection) {
      items.push({ id: 'md-copy', label: t('text_viewer.md_ctx_copy'), run: () => writeClipboard(selectedText) });
    }
    items.push({ id: 'md-select-all', label: t('text_viewer.md_ctx_select_all'), run: selectArticle });
    if (selection && onFindText) {
      items.push({
        id: 'md-find-selection',
        label: t('text_viewer.md_ctx_find_selection'),
        run: () => onFindText(selection),
      });
    }
    if (followable && linkHref !== null) {
      items.push({
        id: 'md-open-link',
        label: t('text_viewer.md_ctx_open_link'),
        run: () => followLinkRef.current(linkHref),
      });
      items.push({
        id: 'md-copy-link',
        label: t('text_viewer.md_ctx_copy_link'),
        run: () => {
          const address = markdownLinkAddress(linkHref, docUri);
          if (address) writeClipboard(address);
        },
      });
    }
    if (imageSrc && onOpenUri) {
      items.push({
        id: 'md-open-image',
        label: t('text_viewer.md_ctx_open_image'),
        run: () => openLocalImage(imageSrc),
      });
    }
    if (formulaTex) {
      // The rendered formula copies as loose Unicode symbols; its source is what users want.
      items.push({
        id: 'md-copy-latex',
        label: t('text_viewer.md_ctx_copy_latex'),
        run: () => writeClipboard(formulaTex),
      });
    }
    contributeContextMenuItems(items);
  };

  const openLocalImage = (relPath: string) => {
    const target = classifyMarkdownLink(relPath, docUri);
    if (target.kind === 'document') onOpenUri?.(target.uri);
  };

  const minLevel = useMemo(
    () => (tocItems.length > 0 ? Math.min(...tocItems.map((i) => i.level)) : 1),
    [tocItems],
  );

  const filteredTocItems = useMemo(() => {
    const needle = tocFilter.trim().toLowerCase();
    if (!needle) return tocItems;
    return tocItems.filter((item) => item.text.toLowerCase().includes(needle));
  }, [tocItems, tocFilter]);

  /** Progress bar and current outline entry for the current scroll offset. */
  const updateScrollIndicators = useCallback(() => {
    const scroller = scrollRef.current;
    const index = getArticleIndex();
    if (!scroller || !index) return;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    setProgress(
      maxScroll > 0 ? Math.min(100, Math.round((scroller.scrollTop / maxScroll) * 100)) : 0,
    );
    if (index.headings.length === 0) return;
    const containerTop = scroller.getBoundingClientRect().top;
    const found = findActiveHeading(index.headings, containerTop, ACTIVE_HEADING_OFFSET_PX);
    const current = found >= 0 ? index.headings[found].id : tocItemsRef.current[0]?.id;
    if (current) setActiveId(current);
  }, [getArticleIndex, setProgress]);

  useEffect(
    () => () => {
      if (scrollFrameRef.current) cancelFrame(scrollFrameRef.current);
      scrollFrameRef.current = 0;
    },
    [],
  );

  const handleScroll = () => {
    // Scrolls caused by a pinned restore are not the user's position.
    if (!pinningRef.current && onReaderAnchorChangeRef.current) {
      if (captureTimerRef.current !== null) window.clearTimeout(captureTimerRef.current);
      captureTimerRef.current = window.setTimeout(flushPendingCapture, POSITION_CAPTURE_DEBOUNCE_MS);
    }
    if (scrollFrameRef.current) return;
    scrollFrameRef.current = requestFrame(() => {
      scrollFrameRef.current = 0;
      updateScrollIndicators();
    });
  };

  const onTocChangeRef = useRef(onTocChange);
  onTocChangeRef.current = onTocChange;

  const closeToc = useCallback(() => {
    onTocChangeRef.current(false);
    toggleRef.current?.focus({ preventScroll: true });
  }, []);

  const handleJumpHeading = useCallback(
    (id: string) => {
      setActiveId(id);
      const article = articleRef.current;
      if (!article) return;
      const target = article.querySelector(`#${CSS.escape(id)}`);
      if (target && typeof target.scrollIntoView === 'function') {
        rememberPosition();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      if (panelRef.current && getComputedStyle(panelRef.current).position === 'absolute') {
        closeToc();
      }
    },
    [closeToc, rememberPosition],
  );

  const widthClass = widthMode === 'full' ? 'max-w-none' : 'max-w-3xl';

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {isTruncatedLarge && (
        <div
          data-testid="md-truncated-banner"
          className="flex items-center justify-between gap-2 border-b border-[var(--ov-border)] bg-[var(--ov-surface)] px-3 py-1.5 text-xs text-[var(--ov-fg)]"
        >
          <span>{t('text_viewer.md_large_truncated_hint', { count: previewLineCount })}</span>
          {onSwitchToSource && (
            <button
              type="button"
              data-testid="md-truncated-switch-source-btn"
              onClick={onSwitchToSource}
              className="ov-btn-ghost border border-[var(--ov-border)] px-2 text-[11px]"
            >
              {t('text_viewer.mode_source')}
            </button>
          )}
        </div>
      )}
      {remoteImageCount > 0 && !remoteImagesAllowed && (
        <div
          data-testid="md-remote-images-banner"
          role="status"
          className="flex items-center justify-between gap-2 border-b border-[var(--ov-border)] bg-[var(--ov-surface)] px-3 py-1.5 text-xs text-[var(--ov-fg)]"
        >
          <span className="min-w-0">
            {t('text_viewer.md_remote_images_blocked', { count: remoteImageCount })}
          </span>
          <button
            type="button"
            data-testid="md-remote-images-load-btn"
            onClick={handleLoadRemoteImages}
            className="ov-btn-ghost border border-[var(--ov-border)] px-2 text-[11px]"
          >
            {t('text_viewer.md_remote_images_load')}
          </button>
        </div>
      )}

      <div
        ref={stageRef}
        className="ov-md-stage relative flex min-h-0 min-w-0 flex-1"
        data-side={tocSide}
        data-open={tocOpen && tocItems.length > 0}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && panelRef.current) {
            e.preventDefault();
            e.stopPropagation();
            closeToc();
          }
        }}
      >
        {tocItems.length > 0 && (
          <button
            ref={toggleRef}
            type="button"
            data-testid="md-toc-toggle-btn"
            className="ov-md-toc-handle"
            aria-expanded={tocOpen}
            aria-controls={tocOpen ? `md-toc-${docId}` : undefined}
            aria-label={t(tocOpen ? 'text_viewer.md_toc_close' : 'text_viewer.md_toc_open')}
            title={t(tocOpen ? 'text_viewer.md_toc_close' : 'text_viewer.md_toc_open')}
            onClick={() => onTocChange(!tocOpen)}
          >
            {(tocSide === 'left') !== tocOpen ? <IconChevronRight /> : <IconChevronLeft />}
          </button>
        )}
        {tocOpen && tocItems.length > 0 && (
          <MarkdownTocPanel
            panelRef={panelRef}
            docId={docId}
            totalCount={tocItems.length}
            items={filteredTocItems}
            minLevel={minLevel}
            activeId={activeId}
            filter={tocFilter}
            onFilterChange={setTocFilter}
            onJump={handleJumpHeading}
          />
        )}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          onContextMenu={handleReaderContextMenu}
          className="min-h-0 min-w-0 flex-1 overflow-auto px-9 py-6"
        >
          <article
            ref={articleRef}
            data-testid="md-article"
            data-ov-print-root=""
            className={`ov-markdown mx-auto ${widthClass}`}
            style={{ fontSize: `${fontSize}px` }}
            onMouseOver={handleArticleMouseOver}
            onMouseLeave={() => setHoverHref(null)}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
      </div>

      {/* Bottom 2px reading progress bar; written directly on scroll (see setProgress). */}
      <div
        ref={progressBarRef}
        data-testid="md-progress-bar"
        className="h-[2px] w-full shrink-0 bg-[var(--ov-border-subtle)]/40"
        title="0%"
        aria-hidden="true"
      >
        <div
          ref={progressFillRef}
          className="h-full bg-[var(--ov-log-info)] transition-[width] duration-100"
          style={{ width: '0%' }}
        />
      </div>

      {hoverHref && (
        <ViewerStatusItems>
          <span
            data-testid="md-link-target"
            className="min-w-0 max-w-[60vw] truncate font-mono text-[11px] text-[var(--ov-muted)]"
            title={hoverHref}
          >
            {hoverHref}
          </span>
        </ViewerStatusItems>
      )}

      {/* Click-to-Zoom Image Lightbox (Dismiss on outside click or Escape) */}
      {lightboxImg && (
        <div
          data-testid="md-image-lightbox"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxImg(null)}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 p-6"
        >
          <img
            src={lightboxImg.src}
            alt={lightboxImg.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
          />
          {lightboxImg.alt && (
            <span className="mt-2 rounded bg-black/60 px-3 py-1 text-xs text-white/90">
              {lightboxImg.alt}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
