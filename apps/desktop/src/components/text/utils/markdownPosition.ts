/**
 * Reading position of the rendered Markdown view, expressed in source lines.
 *
 * The renderer tags block elements with their 0-based source line (`data-source-line`). In
 * document order those lines never decrease and neither do the blocks' top edges, so both
 * directions (scroll offset -> source line, source line -> scroll offset) are binary searches.
 */

/** A rendered block tagged with its source line, in scroll-content coordinates. */
export interface SourceBlock {
  line: number;
  top: number;
  height: number;
}

/**
 * Blocks in document order, read through accessors so a list can measure each block only when
 * a search actually looks at it (see `measureSourceBlocks`).
 */
export interface SourceBlockList {
  readonly length: number;
  line(index: number): number;
  top(index: number): number;
  height(index: number): number;
}

type Blocks = readonly SourceBlock[] | SourceBlockList;

function listOf(blocks: Blocks): SourceBlockList {
  if (!Array.isArray(blocks)) return blocks as SourceBlockList;
  const array = blocks as readonly SourceBlock[];
  return {
    length: array.length,
    line: (i) => array[i].line,
    top: (i) => array[i].top,
    height: (i) => array[i].height,
  };
}

/**
 * Reader position: the `nth` block (among blocks starting on the same `line`) that holds the top
 * of the viewport, `ratio` of the way down that block. `topLine` is the source line at the top of
 * the viewport, interpolated inside the block; it is the document position shared with the
 * source view.
 */
export interface MarkdownReaderAnchor {
  line: number;
  nth: number;
  ratio: number;
  topLine: number;
}

/**
 * Where the reader should scroll to: an exact anchor, a source line to interpolate, or an
 * in-document fragment (`#heading`, resolved against the rendered DOM).
 */
export type MarkdownReaderTarget =
  | { kind: 'anchor'; anchor: MarkdownReaderAnchor }
  | { kind: 'line'; line: number }
  | { kind: 'fragment'; href: string };

const TOP_TOLERANCE_PX = 0.5;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** Whether two anchors describe the same position (scrolling did not move it). */
export function sameReaderAnchor(
  a: MarkdownReaderAnchor | null,
  b: MarkdownReaderAnchor | null,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.line === b.line &&
    a.nth === b.nth &&
    a.topLine === b.topLine &&
    Math.abs(a.ratio - b.ratio) < 1e-4
  );
}

/** Scroll offset that brings `el` to the top of `scroller`. */
export function scrollTopOfElement(el: Element, scroller: HTMLElement): number {
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/** First line after block `index` that is greater than its own, if any. */
function nextGreaterLine(blocks: SourceBlockList, index: number): number | undefined {
  const line = blocks.line(index);
  for (let i = index + 1; i < blocks.length; i++) {
    if (blocks.line(i) > line) return blocks.line(i);
  }
  return undefined;
}

/** Index of the last block for which `pred` holds, assuming `pred` is true for a prefix. */
function lastIndexWhere(blocks: SourceBlockList, pred: (index: number) => boolean): number {
  let lo = 0;
  let hi = blocks.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pred(mid)) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Reader anchor for a viewport whose top edge sits at `viewTop` (scroll-content coordinates). */
export function captureReaderAnchor(blocks: Blocks, viewTop: number): MarkdownReaderAnchor | null {
  const list = listOf(blocks);
  if (list.length === 0) return null;
  const found = lastIndexWhere(list, (i) => list.top(i) <= viewTop + TOP_TOLERANCE_PX);
  const index = Math.max(0, found);
  const line = list.line(index);
  const ratio =
    found < 0 ? 0 : clamp01((viewTop - list.top(index)) / Math.max(1, list.height(index)));
  let nth = 0;
  for (let i = index - 1; i >= 0 && list.line(i) === line; i--) nth++;
  const next = nextGreaterLine(list, index);
  const topLine = next === undefined ? line : line + Math.floor(ratio * (next - line));
  return { line, nth, ratio, topLine };
}

/** Scroll offset showing source line `line` at the top, interpolated inside its block. */
function scrollTopForLine(blocks: SourceBlockList, line: number): number {
  const index = lastIndexWhere(blocks, (i) => blocks.line(i) <= line);
  if (index < 0) return 0;
  const blockLine = blocks.line(index);
  const next = nextGreaterLine(blocks, index);
  // Past the last tagged block (e.g. beyond a large document's preview): stay on that block.
  if (next === undefined) return blocks.top(index);
  return blocks.top(index) + clamp01((line - blockLine) / (next - blockLine)) * blocks.height(index);
}

/** Scroll offset for `target`, or `null` when nothing is tagged yet (or it is a fragment). */
export function resolveTargetScrollTop(
  blocks: Blocks,
  target: MarkdownReaderTarget,
): number | null {
  const list = listOf(blocks);
  if (list.length === 0 || target.kind === 'fragment') return null;
  if (target.kind === 'line') return scrollTopForLine(list, target.line);
  const { line, nth, ratio, topLine } = target.anchor;
  const index = lastIndexWhere(list, (i) => list.line(i) < line) + 1 + nth;
  if (index < list.length && list.line(index) === line) {
    return list.top(index) + clamp01(ratio) * list.height(index);
  }
  // The content changed since the anchor was taken: fall back to its source line.
  return scrollTopForLine(list, topLine);
}

/**
 * Restore target when entering the reader at source line `startLine`. `syncedLine` is the
 * source line the anchor was last mirrored to (the source view clamps lines near the end).
 */
export function readerTargetForLine(
  startLine: number,
  anchor: MarkdownReaderAnchor | null,
  syncedLine: number | null = null,
): MarkdownReaderTarget {
  // Reuse the exact anchor only while the shared position has not moved elsewhere since.
  return anchor && (anchor.topLine === startLine || syncedLine === startLine)
    ? { kind: 'anchor', anchor }
    : { kind: 'line', line: startLine };
}

/** Validates a persisted anchor (`TabViewState.mdReaderAnchor`). */
export function parseReaderAnchor(raw: unknown): MarkdownReaderAnchor | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { line, nth, ratio, topLine } = raw as Record<string, unknown>;
  const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
  if (!isCount(line) || !isCount(nth) || !isCount(topLine)) return undefined;
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return undefined;
  return { line, nth, ratio: clamp01(ratio), topLine };
}
