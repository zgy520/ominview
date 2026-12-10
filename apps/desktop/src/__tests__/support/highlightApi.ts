/**
 * jsdom implements neither the CSS Custom Highlight API (`Highlight`, `CSS.highlights`) nor
 * `Range#getBoundingClientRect`. These stand-ins let the reader's page search take the path it
 * takes in WebView2; `withoutHighlightApi` removes them to exercise the `<mark>` fallback.
 */
import { ACTIVE_HIT_HIGHLIGHT, HIT_HIGHLIGHT } from '../../components/text/utils/readerSearch';

class TestHighlight extends Set<AbstractRange> {
  priority = 0;
  type = 'highlight';

  // `new Highlight(a, b)` takes the ranges one by one; `Set` takes one iterable.
  constructor(...ranges: AbstractRange[]) {
    super(ranges);
  }
}

interface HighlightGlobals {
  Highlight?: unknown;
  CSS?: { highlights?: Map<string, Set<AbstractRange>> };
}

const globals = globalThis as unknown as HighlightGlobals;

function registry(): Map<string, Set<AbstractRange>> | undefined {
  return globals.CSS?.highlights;
}

export function installHighlightApi(): void {
  if (typeof globals.Highlight !== 'function') globals.Highlight = TestHighlight;
  if (!globals.CSS) globals.CSS = {};
  if (!globals.CSS.highlights) globals.CSS.highlights = new Map();
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Range.prototype.getBoundingClientRect = function zeroRect() {
      return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) } as DOMRect;
    };
  }
}

/** Takes the Highlight API away; the returned function puts it back. */
export function withoutHighlightApi(): () => void {
  const saved = globals.Highlight;
  globals.Highlight = undefined;
  return () => {
    globals.Highlight = saved;
  };
}

/** Drops every registered highlight (between tests). */
export function resetHighlights(): void {
  registry()?.clear();
}

function rangeTexts(name: string): string[] {
  const highlight = registry()?.get(name);
  return highlight ? Array.from(highlight, (range) => (range as Range).toString()) : [];
}

/** Text of every page search hit currently highlighted in the reader. */
export function readerHitTexts(): string[] {
  return rangeTexts(HIT_HIGHLIGHT);
}

/** Elements holding the hits (each hit's text node parent), in document order. */
export function readerHitElements(): Element[] {
  const highlight = registry()?.get(HIT_HIGHLIGHT);
  return highlight
    ? Array.from(highlight, (range) => (range as Range).startContainer.parentElement as Element)
    : [];
}

/** Position of the current hit among all hits, or -1. */
export function activeReaderHitIndex(): number {
  const all = registry()?.get(HIT_HIGHLIGHT);
  const active = registry()?.get(ACTIVE_HIT_HIGHLIGHT);
  const current = active ? Array.from(active)[0] : undefined;
  return all && current ? Array.from(all).indexOf(current) : -1;
}

/** Text of the current hit, or `null`. */
export function activeReaderHitText(): string | null {
  return rangeTexts(ACTIVE_HIT_HIGHLIGHT)[0] ?? null;
}

/** The element holding the current hit (its text node's parent), or `null`. */
export function activeReaderHitElement(): Element | null {
  const highlight = registry()?.get(ACTIVE_HIT_HIGHLIGHT);
  const range = highlight ? (Array.from(highlight)[0] as Range | undefined) : undefined;
  return range?.startContainer.parentElement ?? null;
}
