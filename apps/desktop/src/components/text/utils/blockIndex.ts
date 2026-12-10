/**
 * Cached, document-ordered lists of the reader's tagged blocks and headings, measured on demand.
 *
 * Block tops never decrease in document order, so finding the block (or heading) at a scroll
 * offset is a binary search that lays out and measures only O(log n) elements instead of all of
 * them. The element lists only change with the rendered HTML or when a `<details>` is opened or
 * closed; callers rebuild them then.
 */
import type { SourceBlockList } from './markdownPosition';

export interface SourceBlockIndex {
  readonly elements: readonly HTMLElement[];
  readonly lines: readonly number[];
}

/**
 * Whether `el` is hidden inside a closed `<details>` of `root` (anything but its summary). Such
 * elements have no layout box, so measuring them would break the ordering searches rely on.
 */
export function isInClosedDetails(el: Element, root: Element): boolean {
  let child: Element = el;
  for (let parent = el.parentElement; parent && parent !== root; parent = parent.parentElement) {
    if (
      parent.tagName === 'DETAILS' &&
      !parent.hasAttribute('open') &&
      !(child.tagName === 'SUMMARY' && parent.querySelector(':scope > summary') === child)
    ) {
      return true;
    }
    child = parent;
  }
  return false;
}

/** Visible `[data-source-line]` blocks of `article` in document order, lines never decreasing. */
export function buildSourceBlockIndex(article: HTMLElement): SourceBlockIndex {
  const checkDetails = article.querySelector('details:not([open])') !== null;
  const elements: HTMLElement[] = [];
  const lines: number[] = [];
  let lastLine = 0;
  for (const el of Array.from(article.querySelectorAll<HTMLElement>('[data-source-line]'))) {
    const line = Number(el.dataset.sourceLine);
    // An out-of-order line (written by hand in raw HTML) would break the line searches.
    if (!Number.isInteger(line) || line < lastLine) continue;
    if (checkDetails && isInClosedDetails(el, article)) continue;
    elements.push(el);
    lines.push(line);
    lastLine = line;
  }
  return { elements, lines };
}

/**
 * The indexed blocks in `scroller`'s content coordinates. Each block is measured the first time
 * it is asked for, and only once: use the list right away, before the layout changes.
 */
export function measureSourceBlocks(index: SourceBlockIndex, scroller: HTMLElement): SourceBlockList {
  let origin: number | null = null;
  const rects = new Map<number, DOMRect>();
  const rectOf = (i: number): DOMRect => {
    let rect = rects.get(i);
    if (!rect) {
      rect = index.elements[i].getBoundingClientRect();
      rects.set(i, rect);
    }
    return rect;
  };
  const originOf = (): number => {
    if (origin === null) origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
    return origin;
  };
  return {
    length: index.elements.length,
    line: (i) => index.lines[i],
    top: (i) => rectOf(i).top - originOf(),
    height: (i) => rectOf(i).height,
  };
}

/** Visible headings of `article` that carry an id, in document order. */
export function buildHeadingIndex(article: HTMLElement): HTMLElement[] {
  const checkDetails = article.querySelector('details:not([open])') !== null;
  return Array.from(article.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')).filter(
    (el) =>
      el.id !== '' &&
      (el.textContent ?? '').trim() !== '' &&
      !(checkDetails && isInClosedDetails(el, article)),
  );
}

/**
 * Index of the last heading whose top is at most `offset` px below `containerTop` (viewport
 * coordinates), or -1 when every heading is further down.
 */
export function findActiveHeading(
  headings: readonly HTMLElement[],
  containerTop: number,
  offset: number,
): number {
  let lo = 0;
  let hi = headings.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (headings[mid].getBoundingClientRect().top - containerTop <= offset) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}
