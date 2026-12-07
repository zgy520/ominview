import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildMarkdownLocalImageUrl } from '../../services/engineClient';
import { useAppStore } from '../../store/appStore';
import { IconChevronLeft, IconChevronRight } from '../Icons';
import type { MarkdownWidthMode } from '../../types/text';
import {
  resolveSyntaxLanguage,
  syntaxTokenStyle,
  tokenizeSyntaxLine,
} from './utils/syntaxHighlight';

export interface MarkdownTocItem {
  id: string;
  level: number;
  text: string;
  slug: string;
}

interface MarkdownViewerPaneProps {
  docId: number;
  html: string;
  fontSize: number;
  widthMode: MarkdownWidthMode;
  tocOpen: boolean;
  searchQuery?: string;
  caseSensitive?: boolean;
  useRegex?: boolean;
  readerHitIndex?: number;
  onTocChange: (open: boolean) => void;
  onAdjustFontSize: (step: -1 | 1) => void;
  onSwitchToSource?: () => void;
  onReaderSearchCountChange?: (count: number) => void;
}

function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unwrapSearchMarks(root: HTMLElement) {
  const marks = Array.from(root.querySelectorAll('mark.ov-md-hit'));
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark);
    parent.normalize();
  }
}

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

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let cur: Node | null;
  while ((cur = walker.nextNode())) {
    const parent = cur.parentElement;
    if (
      !parent ||
      parent.closest('.ov-md-code-header') ||
      parent.closest('button') ||
      !cur.nodeValue
    ) {
      continue;
    }
    textNodes.push(cur as Text);
  }

  const marks: HTMLElement[] = [];
  const MAX_MARKS = 2000;

  for (const node of textNodes) {
    if (marks.length >= MAX_MARKS) break;
    const text = node.nodeValue ?? '';
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    let last = 0;
    let frag: DocumentFragment | null = null;

    while ((m = re.exec(text)) !== null && marks.length < MAX_MARKS) {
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
  }

  return marks;
}

export function MarkdownViewerPane({
  docId,
  html,
  fontSize,
  widthMode,
  tocOpen,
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
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const searchMarksRef = useRef<HTMLElement[]>([]);

  const [tocItems, setTocItems] = useState<MarkdownTocItem[]>([]);
  const [tocFilter, setTocFilter] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState(0);
  const [isTruncatedLarge, setIsTruncatedLarge] = useState(false);
  const [previewLineCount, setPreviewLineCount] = useState(2000);
  const [lightboxImg, setLightboxImg] = useState<{ src: string; alt: string } | null>(null);

  const copyLabel = t('text_viewer.md_copy_code');
  const copiedLabel = t('text_viewer.json_copied');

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

    // 1. Collect headings for TOC navigation
    const headings = Array.from(article.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    const nextToc: MarkdownTocItem[] = [];
    headings.forEach((el, idx) => {
      const id = el.id || `ov-md-h-${idx}`;
      if (!el.id) el.id = id;
      const level = Number(el.tagName.slice(1)) || 1;
      const text = (el.textContent ?? '').trim();
      if (text) {
        nextToc.push({ id, level, text, slug: slugifyHeading(text) });
      }
    });
    setTocItems(nextToc);
    setActiveId(nextToc[0]?.id ?? null);
    setProgressPct(0);

    // 2. Hydrate local relative images & attach click-to-lightbox
    const cleanups: Array<() => void> = [];
    const imgs = Array.from(article.querySelectorAll('img'));
    for (const img of imgs) {
      const rawSrc = img.getAttribute('src') ?? '';
      if (rawSrc.startsWith('omniview-md-rel://')) {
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

    // 4. Enhance fenced code blocks with dedicated header bar (language badge + copy button) and safe syntax highlighting
    const preBlocks = Array.from(article.querySelectorAll('pre'));
    for (const pre of preBlocks) {
      const code = pre.querySelector('code');
      if (!code) continue;
      const rawCode = code.textContent ?? '';

      const langClass = Array.from(code.classList).find((c) => c.startsWith('language-'));
      const langHint = langClass ? langClass.slice('language-'.length) : '';
      const synLang = langHint ? resolveSyntaxLanguage(langHint) : null;
      if (synLang && rawCode.length <= 32_768) {
        const frag = document.createDocumentFragment();
        const rawLines = rawCode.split('\n');
        rawLines.forEach((lineText, lineIdx) => {
          const tokens = tokenizeSyntaxLine(lineText, synLang);
          for (const tok of tokens) {
            const st = syntaxTokenStyle(tok.kind);
            if (st) {
              const span = document.createElement('span');
              if (st.color) span.style.color = st.color;
              if (st.fontStyle) span.style.fontStyle = st.fontStyle;
              span.textContent = tok.text;
              frag.appendChild(span);
            } else {
              frag.appendChild(document.createTextNode(tok.text));
            }
          }
          if (lineIdx < rawLines.length - 1) {
            frag.appendChild(document.createTextNode('\n'));
          }
        });
        code.textContent = '';
        code.appendChild(frag);
      }

      const wrap = document.createElement('div');
      wrap.className = 'ov-md-code-wrap';

      const header = document.createElement('div');
      header.className = 'ov-md-code-header';

      const langBadge = document.createElement('span');
      langBadge.setAttribute('data-testid', 'md-code-lang-badge');
      langBadge.className = 'font-mono uppercase tracking-wider text-[10px]';
      langBadge.textContent = langHint || 'TEXT';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-testid', 'md-code-copy-btn');
      btn.textContent = copyLabel;
      btn.className = 'ov-btn-ghost h-5 px-2 font-sans text-[10px] text-[var(--ov-fg)]';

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

      header.appendChild(langBadge);
      header.appendChild(btn);

      if (!pre.parentElement?.classList.contains('ov-md-code-wrap') && pre.parentNode) {
        pre.parentNode.insertBefore(wrap, pre);
        wrap.appendChild(header);
        wrap.appendChild(pre);
      }

      cleanups.push(() => {
        if (timer !== null) window.clearTimeout(timer);
        btn.removeEventListener('click', onClick);
      });
    }

    // 5. Intercept in-document `#anchor` link clicks for smooth heading navigation
    const onArticleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest('a') as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute('href') ?? '';
      if (!href.startsWith('#') || href === '#blocked-unsafe-url') return;
      e.preventDefault();
      const rawHash = decodeURIComponent(href.slice(1)).trim();
      const byId = nextToc.find((item) => item.id === rawHash);
      const bySlug = nextToc.find((item) => item.slug === slugifyHeading(rawHash));
      const matched = byId ?? bySlug;
      if (matched) {
        setActiveId(matched.id);
        const dest = article.querySelector(`#${matched.id}`);
        if (dest && typeof dest.scrollIntoView === 'function') {
          dest.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    };
    article.addEventListener('click', onArticleClick);
    cleanups.push(() => article.removeEventListener('click', onArticleClick));

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [docId, html, copyLabel, copiedLabel]);

  const onReaderSearchCountChangeRef = useRef(onReaderSearchCountChange);
  onReaderSearchCountChangeRef.current = onReaderSearchCountChange;

  // Apply live in-reader search highlights whenever query changes
  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    unwrapSearchMarks(article);
    const marks = applySearchMarks(article, searchQuery, caseSensitive, useRegex);
    searchMarksRef.current = marks;
    onReaderSearchCountChangeRef.current?.(marks.length);
  }, [html, searchQuery, caseSensitive, useRegex]);

  // Highlight and scroll to the active in-reader search hit
  useEffect(() => {
    const marks = searchMarksRef.current;
    if (marks.length === 0) return;
    const clampedIdx = ((readerHitIndex % marks.length) + marks.length) % marks.length;
    marks.forEach((m, idx) => {
      if (idx === clampedIdx) {
        m.classList.add('ov-md-hit-active');
      } else {
        m.classList.remove('ov-md-hit-active');
      }
    });
    const activeMark = marks[clampedIdx];
    if (activeMark && typeof activeMark.scrollIntoView === 'function') {
      activeMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [readerHitIndex, searchQuery, caseSensitive, useRegex, html]);

  const minLevel = useMemo(
    () => (tocItems.length > 0 ? Math.min(...tocItems.map((i) => i.level)) : 1),
    [tocItems],
  );

  const filteredTocItems = useMemo(() => {
    const needle = tocFilter.trim().toLowerCase();
    if (!needle) return tocItems;
    return tocItems.filter((item) => item.text.toLowerCase().includes(needle));
  }, [tocItems, tocFilter]);

  const handleScroll = () => {
    const scroller = scrollRef.current;
    const article = articleRef.current;
    if (!scroller || !article) return;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    setProgressPct(maxScroll > 0 ? Math.min(100, Math.round((scroller.scrollTop / maxScroll) * 100)) : 0);

    if (tocItems.length === 0) return;
    const containerTop = scroller.getBoundingClientRect().top;
    let current = tocItems[0].id;
    for (const item of tocItems) {
      const el = article.querySelector(`#${item.id}`);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top - containerTop <= 48) {
        current = item.id;
      } else {
        break;
      }
    }
    setActiveId(current);
  };

  const closeToc = () => {
    onTocChange(false);
    toggleRef.current?.focus({ preventScroll: true });
  };

  const handleJumpHeading = (id: string) => {
    setActiveId(id);
    const article = articleRef.current;
    if (!article) return;
    const target = article.querySelector(`#${id}`);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (panelRef.current && getComputedStyle(panelRef.current).position === 'absolute') closeToc();
  };

  const widthClass =
    widthMode === 'full' ? 'max-w-none' : widthMode === 'wide' ? 'max-w-5xl' : 'max-w-3xl';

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

      <div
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
          <aside
            ref={panelRef}
            id={`md-toc-${docId}`}
            data-testid="markdown-toc-panel"
            aria-label={t('text_viewer.md_toc_title')}
            className="ov-md-toc-panel flex min-h-0 min-w-0 shrink-0 flex-col bg-[var(--ov-chrome)] text-xs"
          >
            <div className="flex items-center border-b border-[var(--ov-border-subtle)] px-8 py-2">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-[var(--ov-fg)]">
                  {t('text_viewer.md_toc_title')}
                </span>
                <span className="ov-num rounded bg-[var(--ov-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ov-muted)]">
                  {tocItems.length}
                </span>
              </div>
            </div>
            {tocItems.length >= 4 && (
              <div className="border-b border-[var(--ov-border-subtle)] px-2 py-1.5">
                <input
                  type="text"
                  data-testid="md-toc-filter-input"
                  value={tocFilter}
                  onChange={(e) => setTocFilter(e.target.value)}
                  placeholder={t('text_viewer.md_toc_filter_placeholder')}
                  className="ov-input h-6 w-full text-[11px]"
                />
              </div>
            )}
            <nav className="min-h-0 flex-1 overflow-y-auto p-2">
              <ul className="flex flex-col gap-0.5">
                {filteredTocItems.map((item) => {
                  const indentPx = Math.min(4, Math.max(0, item.level - minLevel)) * 12 + 8;
                  const isActive = activeId === item.id;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        data-testid={`md-toc-item-${item.id}`}
                        aria-current={isActive ? 'location' : undefined}
                        onClick={() => handleJumpHeading(item.id)}
                        style={{ paddingInlineStart: `${indentPx}px` }}
                        className={`w-full truncate rounded py-1 pe-2 text-start text-[11px] transition-colors ${
                          isActive
                            ? 'bg-[var(--ov-accent-soft)] font-semibold text-[var(--ov-fg)]'
                            : 'text-[var(--ov-muted)] hover:bg-[var(--ov-surface)] hover:text-[var(--ov-fg)]'
                        }`}
                        title={item.text}
                      >
                        {item.text}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </aside>
        )}
        <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 min-w-0 flex-1 overflow-auto px-9 py-6">
          <article
            ref={articleRef}
            data-testid="md-article"
            className={`ov-markdown mx-auto ${widthClass}`}
            style={{ fontSize: `${fontSize}px` }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
      </div>

      {/* Bottom 2px Reading Progress Bar (physically separated from top tab strip) */}
      <div
        data-testid="md-progress-bar"
        className="h-[2px] w-full shrink-0 bg-[var(--ov-border-subtle)]/40"
        title={`${progressPct}%`}
        aria-hidden="true"
      >
        <div
          className="h-full bg-[var(--ov-log-info)] transition-[width] duration-100"
          style={{ width: `${progressPct}%` }}
        />
      </div>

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
