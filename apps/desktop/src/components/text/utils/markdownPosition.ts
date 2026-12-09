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

/** Measures every `[data-source-line]` element of `article` relative to `scroller`'s content. */
export function readSourceBlocks(article: HTMLElement, scroller: HTMLElement): SourceBlock[] {
  const origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
  const blocks: SourceBlock[] = [];
  let lastTop = Number.NEGATIVE_INFINITY;
  for (const el of Array.from(article.querySelectorAll<HTMLElement>('[data-source-line]'))) {
    const line = Number(el.dataset.sourceLine);
    if (!Number.isInteger(line) || line < 0) continue;
    const rect = el.getBoundingClientRect();
    // Sub-pixel rounding (e.g. collapsed margins) must not break the ordering searches rely on.
    lastTop = Math.max(lastTop, rect.top - origin);
    blocks.push({ line, top: lastTop, height: rect.height });
  }
  return blocks;
}

/** Scroll offset that brings `el` to the top of `scroller`. */
export function scrollTopOfElement(el: Element, scroller: HTMLElement): number {
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/** First line after `blocks[index]` that is greater than its own, if any. */
function nextGreaterLine(blocks: SourceBlock[], index: number): number | undefined {
  const line = blocks[index].line;
  for (let i = index + 1; i < blocks.length; i++) {
    if (blocks[i].line > line) return blocks[i].line;
  }
  return undefined;
}

/** Index of the last block for which `pred` holds, assuming `pred` is true for a prefix. */
function lastIndexWhere(blocks: SourceBlock[], pred: (b: SourceBlock) => boolean): number {
  let lo = 0;
  let hi = blocks.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pred(blocks[mid])) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Reader anchor for a viewport whose top edge sits at `viewTop` (scroll-content coordinates). */
export function captureReaderAnchor(
  blocks: SourceBlock[],
  viewTop: number,
): MarkdownReaderAnchor | null {
  if (blocks.length === 0) return null;
  const found = lastIndexWhere(blocks, (b) => b.top <= viewTop + TOP_TOLERANCE_PX);
  const index = Math.max(0, found);
  const block = blocks[index];
  const ratio = found < 0 ? 0 : clamp01((viewTop - block.top) / Math.max(1, block.height));
  let nth = 0;
  for (let i = index - 1; i >= 0 && blocks[i].line === block.line; i--) nth++;
  const next = nextGreaterLine(blocks, index);
  const topLine =
    next === undefined ? block.line : block.line + Math.floor(ratio * (next - block.line));
  return { line: block.line, nth, ratio, topLine };
}

/** Scroll offset showing source line `line` at the top, interpolated inside its block. */
function scrollTopForLine(blocks: SourceBlock[], line: number): number {
  const index = lastIndexWhere(blocks, (b) => b.line <= line);
  if (index < 0) return 0;
  const block = blocks[index];
  const next = nextGreaterLine(blocks, index);
  // Past the last tagged block (e.g. beyond a large document's preview): stay on that block.
  if (next === undefined) return block.top;
  return block.top + clamp01((line - block.line) / (next - block.line)) * block.height;
}

/** Scroll offset for `target`, or `null` when nothing is tagged yet (or it is a fragment). */
export function resolveTargetScrollTop(
  blocks: SourceBlock[],
  target: MarkdownReaderTarget,
): number | null {
  if (blocks.length === 0 || target.kind === 'fragment') return null;
  if (target.kind === 'line') return scrollTopForLine(blocks, target.line);
  const { line, nth, ratio, topLine } = target.anchor;
  const first = lastIndexWhere(blocks, (b) => b.line < line) + 1;
  const block = blocks[first + nth];
  if (block && block.line === line) return block.top + clamp01(ratio) * block.height;
  // The content changed since the anchor was taken: fall back to its source line.
  return scrollTopForLine(blocks, topLine);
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
