import { ownerDocumentOf, ownerWindowOf } from './epubDom';

const TIGHTEN_ATTR = 'data-ov-orphan-tight';
const TIGHTEN_STEPS = ['-0.012em', '-0.024em', '-0.036em', '-0.048em'] as const;
const MAX_TAIL_CHARS = 12;
const CHUNK_SIZE = 24;

interface LineBucket {
  coord: number;
  span: number;
}

function collectTrailingCharRange(p: HTMLElement, maxChars: number): Range | null {
  const doc = ownerDocumentOf(p);
  const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  const nodes: Array<{ node: Text; text: string }> = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const t = node as Text;
    const val = t.nodeValue ?? '';
    if (val.length === 0) continue;
    const parent = t.parentElement;
    if (!parent || parent.closest('rt, rp, button')) continue;
    nodes.push({ node: t, text: val });
  }
  if (nodes.length === 0) return null;

  let endNode: Text | null = null;
  let endOffset = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let count = 0;

  for (let ni = nodes.length - 1; ni >= 0; ni--) {
    const { node: t, text } = nodes[ni];
    for (let ci = text.length - 1; ci >= 0; ci--) {
      const ch = text[ci];
      if (!endNode) {
        if (/\s/.test(ch)) continue;
        endNode = t;
        endOffset = ci + 1;
      }
      startNode = t;
      startOffset = ci;
      if (!/\s/.test(ch)) {
        count++;
        if (count >= maxChars) {
          const r = doc.createRange();
          r.setStart(startNode, startOffset);
          r.setEnd(endNode, endOffset);
          return r;
        }
      }
    }
  }

  if (!endNode || !startNode) return null;
  const r = doc.createRange();
  r.setStart(startNode, startOffset);
  r.setEnd(endNode, endOffset);
  return r;
}

function groupRectsIntoReadingLines(
  rects: DOMRectList,
  isVertical: boolean,
  lineTolerance: number,
): LineBucket[] {
  const buckets: Array<{ coordSum: number; count: number; span: number }> = [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (r.width <= 0.5 || r.height <= 0.5) continue;
    const coord = isVertical ? r.right - r.width * 0.5 : r.top + r.height * 0.5;
    const span = isVertical ? r.height : r.width;
    const match = buckets.find((b) => Math.abs(b.coordSum / b.count - coord) <= lineTolerance);
    if (match) {
      match.coordSum += coord;
      match.count += 1;
      match.span += span;
    } else {
      buckets.push({ coordSum: coord, count: 1, span });
    }
  }

  const lines = buckets.map((b) => ({
    coord: b.coordSum / b.count,
    span: b.span,
  }));
  // Sort in visual reading order: top->bottom for horizontal, right->left for vertical-rl.
  lines.sort((a, b) => (isVertical ? b.coord - a.coord : a.coord - b.coord));
  return lines;
}

function isQualifiedParagraph(p: HTMLElement): boolean {
  if (p.closest('pre, code, table, svg, math, [data-ov-orphan-skip]')) return false;
  if (p.querySelector('math, ruby, pre, img, svg, table, br, audio, video')) return false;
  if (p.style.letterSpacing && !p.hasAttribute(TIGHTEN_ATTR)) return false;
  const rawText = (p.textContent ?? '').trim();
  if (rawText.length < 18) return false;
  return true;
}

function tightenSingleParagraph(p: HTMLElement): boolean {
  if (!isQualifiedParagraph(p)) return false;
  const style = ownerWindowOf(p).getComputedStyle(p);
  if (style.textAlign === 'center') return false;
  const fontSizePx = Number.parseFloat(style.fontSize) || 16;
  const isVertical = style.writingMode.startsWith('vertical');
  const lineTol = Math.max(4, fontSizePx * 0.45);
  const orphanMaxSpan = fontSizePx * 2.6;

  const tailRange = collectTrailingCharRange(p, MAX_TAIL_CHARS);
  if (!tailRange || typeof tailRange.getClientRects !== 'function') return false;

  const baseLines = groupRectsIntoReadingLines(tailRange.getClientRects(), isVertical, lineTol);
  if (baseLines.length < 2) return false;

  const origPrevLine = baseLines[baseLines.length - 2];
  const origLastLine = baseLines[baseLines.length - 1];
  // Only intervene when the final line holds 1-2 lonely characters (~<= 2.6em)
  // preceded by a visibly fuller line.
  if (origLastLine.span > orphanMaxSpan || origPrevLine.span < origLastLine.span * 2.2) {
    return false;
  }

  const origLastCoord = origLastLine.coord;
  for (const step of TIGHTEN_STEPS) {
    p.style.letterSpacing = step;
    const nextLines = groupRectsIntoReadingLines(tailRange.getClientRects(), isVertical, lineTol);
    if (nextLines.length === 0) continue;
    const nextLast = nextLines[nextLines.length - 1];
    const pulledUp = isVertical
      ? nextLast.coord >= origLastCoord + lineTol
      : nextLast.coord <= origLastCoord - lineTol;
    if (pulledUp && nextLast.span > orphanMaxSpan) {
      p.setAttribute(TIGHTEN_ATTR, step);
      return true;
    }
  }

  // Could not pull the orphan tail cleanly within half-em total tolerance: keep natural whitespace.
  p.style.letterSpacing = '';
  p.removeAttribute(TIGHTEN_ATTR);
  return false;
}

/** Clears non-destructive orphan tightening styles previously applied to `article`. */
export function clearEpubOrphanTightening(article: HTMLElement): void {
  const marked = article.querySelectorAll<HTMLElement>(`[${TIGHTEN_ATTR}]`);
  for (const el of marked) {
    el.style.letterSpacing = '';
    el.removeAttribute(TIGHTEN_ATTR);
  }
}

/**
 * Non-destructively pulls 1–2 lonely trailing orphan characters on long `<p>` blocks back into
 * the previous line using subtle `letter-spacing` adjustments (without mutating DOM text nodes).
 * Runs in bounded per-frame chunks so large chapters stay responsive.
 */
export function scheduleEpubOrphanTightening(
  article: HTMLElement,
  enabled: boolean,
  onAnyAdjusted?: () => void,
): () => void {
  clearEpubOrphanTightening(article);
  if (!enabled) {
    return () => {};
  }

  const paragraphs = Array.from(article.querySelectorAll<HTMLElement>('p'));
  if (paragraphs.length === 0) {
    return () => {};
  }

  let cursor = 0;
  let adjustedAny = false;
  let cancelled = false;
  let rafId: number | null = null;

  const runChunk = () => {
    rafId = null;
    if (cancelled) return;
    const end = Math.min(paragraphs.length, cursor + CHUNK_SIZE);
    while (cursor < end) {
      if (tightenSingleParagraph(paragraphs[cursor])) {
        adjustedAny = true;
      }
      cursor++;
    }
    if (cursor < paragraphs.length) {
      rafId = window.requestAnimationFrame(runChunk);
    } else if (adjustedAny) {
      onAnyAdjusted?.();
    }
  };

  rafId = window.requestAnimationFrame(runChunk);
  return () => {
    cancelled = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };
}
