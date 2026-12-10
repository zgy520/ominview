/**
 * Syntax highlighting of the reader's fenced code blocks, done lazily: a block is highlighted
 * when it scrolls near the viewport (or before printing), so a document with many large blocks
 * opens without tokenizing all of them up front. Tokens get shared CSS classes, not inline
 * styles.
 */
import {
  syntaxTokenClass,
  tokenizeSyntaxLine,
  type SyntaxLanguage,
} from './syntaxHighlight';

/** Larger blocks stay plain: highlighting them would cost more than it helps. */
export const MAX_HIGHLIGHT_CODE_CHARS = 32_768;
/** Set on a `<code>` once it is highlighted, so re-hydration never does it twice. */
export const HIGHLIGHTED_ATTR = 'data-md-highlighted';
/** How far outside the viewport blocks are highlighted ahead of time. */
const LOOKAHEAD_MARGIN = '800px 0px';

export interface PendingCodeBlock {
  pre: HTMLElement;
  code: HTMLElement;
  language: SyntaxLanguage;
}

export interface CodeHighlighter {
  /** Highlights every pending block now (before printing). */
  highlightAll(): void;
  /** Search hits changed: blocks skipped because of them are tried again. */
  retryAfterSearch(): void;
  dispose(): void;
}

/** Replaces the text of `code` with highlighted token spans. */
export function highlightCode(code: HTMLElement, language: SyntaxLanguage): void {
  const frag = document.createDocumentFragment();
  const lines = (code.textContent ?? '').split('\n');
  lines.forEach((lineText, lineIdx) => {
    for (const token of tokenizeSyntaxLine(lineText, language)) {
      const className = syntaxTokenClass(token.kind);
      if (className) {
        const span = document.createElement('span');
        span.className = className;
        span.textContent = token.text;
        frag.appendChild(span);
      } else {
        frag.appendChild(document.createTextNode(token.text));
      }
    }
    if (lineIdx < lines.length - 1) frag.appendChild(document.createTextNode('\n'));
  });
  code.textContent = '';
  code.appendChild(frag);
  code.setAttribute(HIGHLIGHTED_ATTR, '');
}

/**
 * Highlights `blocks` as they come within reach of `scroller`'s viewport. A block holding search
 * hits (`hasSearchHits`) is left alone until they are gone: re-tokenizing replaces its text, which
 * would drop them. Without `IntersectionObserver` every block is highlighted right away.
 */
export function createCodeHighlighter(
  blocks: readonly PendingCodeBlock[],
  scroller: HTMLElement | null,
  hasSearchHits: (pre: HTMLElement) => boolean = () => false,
): CodeHighlighter {
  const pending = new Map<HTMLElement, PendingCodeBlock>(blocks.map((b) => [b.pre, b]));
  const skipped = new Set<HTMLElement>();

  /** Highlights one block; false when search hits are in the way. */
  const tryHighlight = (block: PendingCodeBlock): boolean => {
    if (block.code.hasAttribute(HIGHLIGHTED_ATTR)) {
      pending.delete(block.pre);
      return true;
    }
    if (hasSearchHits(block.pre)) {
      skipped.add(block.pre);
      return false;
    }
    highlightCode(block.code, block.language);
    pending.delete(block.pre);
    skipped.delete(block.pre);
    return true;
  };

  if (typeof IntersectionObserver !== 'function') {
    for (const block of blocks) tryHighlight(block);
    return {
      highlightAll: () => {
        for (const block of Array.from(pending.values())) tryHighlight(block);
      },
      retryAfterSearch: () => {
        for (const pre of Array.from(skipped)) {
          const block = pending.get(pre);
          if (block) tryHighlight(block);
        }
      },
      dispose: () => {},
    };
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const block = pending.get(entry.target as HTMLElement);
        observer.unobserve(entry.target);
        if (block) tryHighlight(block);
      }
    },
    { root: scroller, rootMargin: LOOKAHEAD_MARGIN },
  );
  for (const block of blocks) observer.observe(block.pre);

  return {
    highlightAll: () => {
      for (const block of Array.from(pending.values())) {
        if (tryHighlight(block)) observer.unobserve(block.pre);
      }
    },
    retryAfterSearch: () => {
      // Observing again reports the block's current visibility right away.
      for (const pre of Array.from(skipped)) {
        if (hasSearchHits(pre)) continue;
        skipped.delete(pre);
        observer.unobserve(pre);
        observer.observe(pre);
      }
    },
    dispose: () => observer.disconnect(),
  };
}
