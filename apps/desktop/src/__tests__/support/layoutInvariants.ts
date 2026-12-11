/**
 * Zero-dependency layout invariant guard for jsdom tests.
 *
 * jsdom performs no layout, so overflow bugs caused by CSS intrinsic sizing can never be
 * measured directly. This guard inspects Tailwind utility classes, inline styles and the
 * rendered text to detect DOM structures that are known to make content blow out of its
 * container in a real browser (Chromium / WebView2):
 *
 * - `flex-row-min-width`: a row flex item defaults to `min-width: auto`, i.e. it can never be
 *   narrower than its min-content width. If such an item (that is not itself a scroll
 *   container) contains wide non-wrapping content — even nested inside an inner scroll
 *   container — the item grows past the window, inner scrollers lose their horizontal
 *   scrollbar and sibling panels are pushed off-screen. Fix: `min-w-0` (or `overflow-hidden`)
 *   on the item.
 * - `flex-fractional-shrink`: `0 < flex-shrink < 1` on a wide item. Once it is the last item that
 *   can still shrink, the flex algorithm only removes that fraction of the overflow, so it keeps
 *   overflowing even with `min-w-0` + `truncate`. Fix: `shrink` (1) or a larger factor.
 * - `flex-col-min-height`: same mechanism vertically for growing (`flex-1`) column items that
 *   wrap a vertical scroll area. Fix: `min-h-0`.
 * - `grid-track-min-width`: `1fr` grid tracks resolve to `minmax(auto, 1fr)`; a grid item with
 *   wide content blows the track out. Fix: `min-w-0` on the item or `minmax(0,1fr)` tracks.
 * - `scroll-centered-overflow`: a scroll container that centers its content along a scrolling
 *   axis pushes overflowing content into the unreachable negative scroll area. Fix: the
 *   `*-center-safe` alignment utilities or `m-auto` on the child.
 * - `table-cell-max-width`: auto-layout tables ignore `max-width` on cells, so `max-w-*` /
 *   `truncate` on `<td>/<th>` never truncates and the column grows to its longest value. Fix:
 *   cap an inner `<div className="max-w-72 truncate">` or use `table-fixed`.
 *
 * "Wide content" is judged from the rendered DOM: non-wrapping text (`whitespace-pre`,
 * `whitespace-nowrap`, `truncate`, `<pre>`) or unbreakable words of at least
 * {@link WIDE_TEXT_CHARS} characters, `w-max` content, and fixed widths of at least
 * {@link WIDE_FIXED_PX}. Layout guard tests therefore feed deliberately long data.
 *
 * Same-origin frames (EPUB book frames) are audited too: a frame never grows with its content,
 * so its document is checked as a layout root of its own.
 */

export type LayoutRule =
  | 'flex-row-min-width'
  | 'flex-fractional-shrink'
  | 'flex-col-min-height'
  | 'grid-track-min-width'
  | 'scroll-centered-overflow'
  | 'table-cell-max-width';

export interface LayoutViolation {
  rule: LayoutRule;
  /** Element that must be fixed (flex/grid item or scroll container). */
  element: Element;
  /** Parent layout container. */
  container: Element;
  /** Descendant whose intrinsic size triggers the blowout, if any. */
  trigger: Element | null;
}

/** Non-wrapping text at least this long is treated as wider than any side-by-side slot. */
export const WIDE_TEXT_CHARS = 80;
/** Fixed widths at or above this size are treated as wide content. */
export const WIDE_FIXED_PX = 480;

const REM_PX = 16;
const SPACING_PX = 4;
const CH_PX = 8;

const NAMED_MAX_WIDTH_PX: Record<string, number> = {
  '3xs': 256,
  '2xs': 288,
  xs: 320,
  sm: 384,
  md: 448,
  lg: 512,
  xl: 576,
  '2xl': 672,
  '3xl': 768,
  '4xl': 896,
  '5xl': 1024,
  '6xl': 1152,
  '7xl': 1280,
  prose: 65 * CH_PX,
};

const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'svg', 'SVG', 'NOSCRIPT']);
const SCROLLING_OVERFLOW = new Set(['hidden', 'auto', 'scroll']);
const SCROLL_BY_DESIGN = new Set(['auto', 'scroll']);
const NO_BREAK_RUN_RE = new RegExp(
  `[^\\s\\-\\u2E80-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF\\uFF00-\\uFFEF]{${WIDE_TEXT_CHARS},}`,
);

/**
 * Layout semantics of hand-written project classes (e.g. `.ov-menubar { display: flex }`),
 * expressed as the equivalent Tailwind tokens. Populated by {@link registerProjectStyles}.
 */
const projectClassTokens = new Map<string, string[]>();

const OVERFLOW_VALUES = new Set(['hidden', 'auto', 'scroll', 'clip', 'visible']);
const CSS_LENGTH_RE = /^\d*\.?\d+(?:px|rem|em|ch)$/;

function declarationToTokens(prop: string, rawValue: string): string[] {
  const value = rawValue.replace(/\s*!important\s*$/, '').trim();
  switch (prop) {
    case 'display':
      if (value === 'flex' || value === 'inline-flex' || value === 'grid' || value === 'inline-grid') {
        return [value];
      }
      return value === 'none' ? ['hidden'] : [];
    case 'flex-direction':
      return value.startsWith('column') ? ['flex-col'] : [];
    case 'white-space':
      if (value === 'nowrap') return ['whitespace-nowrap'];
      if (value === 'pre') return ['whitespace-pre'];
      if (value === 'pre-wrap') return ['whitespace-pre-wrap'];
      return value === 'normal' ? ['whitespace-normal'] : [];
    case 'overflow': {
      const [x, y = x] = value.split(/\s+/);
      const out: string[] = [];
      if (OVERFLOW_VALUES.has(x)) out.push(`overflow-x-${x}`);
      if (OVERFLOW_VALUES.has(y)) out.push(`overflow-y-${y}`);
      return out;
    }
    case 'overflow-x':
    case 'overflow-y':
      return OVERFLOW_VALUES.has(value) ? [`${prop}-${value}`] : [];
    case 'min-width':
      if (value === '0' || value === '0px') return ['min-w-0'];
      return value === 'max-content' ? ['min-w-max'] : [];
    case 'min-height':
      return value === '0' || value === '0px' ? ['min-h-0'] : [];
    case 'width':
      if (value === '100%') return ['w-full'];
      if (value === 'max-content') return ['w-max'];
      return CSS_LENGTH_RE.test(value) ? [`w-[${value}]`] : [];
    case 'max-width':
      if (value === '100%') return ['max-w-full'];
      return CSS_LENGTH_RE.test(value) ? [`max-w-[${value}]`] : [];
    case 'height':
      return CSS_LENGTH_RE.test(value) ? [`h-[${value}]`] : [];
    case 'max-height':
      return CSS_LENGTH_RE.test(value) ? [`max-h-[${value}]`] : [];
    case 'flex-shrink': {
      const n = Number(value);
      if (n === 0) return ['shrink-0'];
      return n > 0 && n < 1 ? [`shrink-[${value}]`] : [];
    }
    case 'flex-grow':
      return Number(value) > 0 ? ['grow'] : [];
    case 'flex':
      if (value === 'none') return ['flex-none'];
      return /^[1-9]/.test(value) ? ['flex-1'] : [];
    case 'overflow-wrap':
      return value === 'anywhere' ? ['wrap-anywhere'] : [];
    case 'word-break':
      return value === 'break-all' ? ['break-all'] : [];
    case 'table-layout':
      return value === 'fixed' ? ['table-fixed'] : [];
    case 'justify-content':
      if (value === 'center') return ['justify-center'];
      return value === 'safe center' ? ['justify-center-safe'] : [];
    case 'align-items':
      if (value === 'center') return ['items-center'];
      return value === 'safe center' ? ['items-center-safe'] : [];
    case 'position':
      return value === 'absolute' || value === 'fixed' ? [value] : [];
    default:
      return [];
  }
}

/**
 * Extracts layout-relevant declarations of plain single-class rules (`.ov-foo { ... }`) from a
 * stylesheet. Conditional at-rules (`@media`, `@supports`, ...) and compound / descendant /
 * pseudo selectors are ignored: they cannot be evaluated without a layout engine, and ignoring
 * them only ever makes the guard stricter for the affected elements.
 */
export function deriveProjectClassTokens(cssText: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const css = cssText.replace(/\/\*[\s\S]*?\*\//g, '');

  const consume = (source: string) => {
    let i = 0;
    let prelude = '';
    while (i < source.length) {
      const ch = source[i];
      if (ch === ';') {
        prelude = '';
        i += 1;
      } else if (ch === '{') {
        let depth = 1;
        let j = i + 1;
        while (j < source.length && depth > 0) {
          if (source[j] === '{') depth += 1;
          else if (source[j] === '}') depth -= 1;
          j += 1;
        }
        const body = source.slice(i + 1, j - 1);
        const head = prelude.trim();
        if (head.startsWith('@layer')) {
          consume(body);
        } else if (!head.startsWith('@')) {
          const tokens: string[] = [];
          for (const decl of body.split(';')) {
            const idx = decl.indexOf(':');
            if (idx <= 0) continue;
            tokens.push(
              ...declarationToTokens(decl.slice(0, idx).trim().toLowerCase(), decl.slice(idx + 1).trim()),
            );
          }
          if (tokens.length > 0) {
            for (const selector of head.split(',')) {
              const m = /^\.([A-Za-z_][\w-]*)$/.exec(selector.trim());
              if (m) out.set(m[1], [...(out.get(m[1]) ?? []), ...tokens]);
            }
          }
        }
        prelude = '';
        i = j;
      } else {
        prelude += ch;
        i += 1;
      }
    }
  };
  consume(css);
  return out;
}

/** Teaches the guard the layout semantics of the project's hand-written CSS classes. */
export function registerProjectStyles(cssText: string): void {
  projectClassTokens.clear();
  for (const [cls, tokens] of deriveProjectClassTokens(cssText)) {
    projectClassTokens.set(cls, tokens);
  }
}

interface ElementInfo {
  classes: Set<string>;
  style: CSSStyleDeclaration | null;
}

/** Body of a same-origin frame's document (EPUB book frames), if any. */
function frameBodyOf(el: Element): HTMLElement | null {
  try {
    return (el as HTMLIFrameElement).contentDocument?.body ?? null;
  } catch {
    return null;
  }
}

class LayoutAnalyzer {
  private readonly infoCache = new WeakMap<Element, ElementInfo>();
  private readonly wideCache = new WeakMap<Element, Element | null>();
  private readonly verticalScrollCache = new WeakMap<Element, Element | null>();
  private readonly breakableCache = new WeakMap<Element, boolean>();
  private readonly textCache = new WeakMap<Element, string>();

  /** Text that takes part in this element's layout (excludes hidden / out-of-flow subtrees). */
  inFlowText(el: Element): string {
    const cached = this.textCache.get(el);
    if (cached !== undefined) return cached;
    let out = '';
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === 3) {
        out += node.textContent ?? '';
      } else if (node.nodeType === 1) {
        const child = node as Element;
        if (this.isSkippedSubtree(child) || this.isOutOfFlow(child)) continue;
        out += this.inFlowText(child);
      }
    }
    this.textCache.set(el, out);
    return out;
  }

  info(el: Element): ElementInfo {
    let cached = this.infoCache.get(el);
    if (!cached) {
      const classes = new Set<string>();
      el.classList.forEach((token) => {
        // Ignore state / responsive variants (`hover:`, `group-hover:`, `md:` ...): the guard
        // validates the default layout only.
        if (!token.includes(':')) {
          const name = token.startsWith('!') ? token.slice(1) : token;
          classes.add(name);
          const derived = projectClassTokens.get(name);
          if (derived) {
            for (const t of derived) classes.add(t);
          }
        }
      });
      // Elements of same-origin frames come from another realm: no `instanceof HTMLElement`.
      const style = (el as Partial<HTMLElement>).style ?? null;
      cached = { classes, style };
      this.infoCache.set(el, cached);
    }
    return cached;
  }

  isSkippedSubtree(el: Element): boolean {
    if (SKIPPED_TAGS.has(el.tagName)) return true;
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') return true;
    if (el.hasAttribute('hidden')) return true;
    const { classes, style } = this.info(el);
    if (classes.has('hidden') || classes.has('sr-only')) return true;
    return style?.display === 'none';
  }

  isOutOfFlow(el: Element): boolean {
    const { classes, style } = this.info(el);
    if (classes.has('absolute') || classes.has('fixed')) return true;
    return style?.position === 'absolute' || style?.position === 'fixed';
  }

  isFlex(el: Element): boolean {
    const { classes, style } = this.info(el);
    if (classes.has('flex') || classes.has('inline-flex')) return true;
    return style?.display === 'flex' || style?.display === 'inline-flex';
  }

  isGrid(el: Element): boolean {
    const { classes, style } = this.info(el);
    if (classes.has('grid') || classes.has('inline-grid')) return true;
    return style?.display === 'grid' || style?.display === 'inline-grid';
  }

  isColumn(el: Element): boolean {
    const { classes, style } = this.info(el);
    if (classes.has('flex-col') || classes.has('flex-col-reverse')) return true;
    return Boolean(style?.flexDirection?.startsWith('column'));
  }

  /** Declared (not computed) overflow per axis. */
  overflow(el: Element): { x: string; y: string } {
    const { classes, style } = this.info(el);
    let x = 'visible';
    let y = 'visible';
    for (const token of classes) {
      let m = /^overflow-(hidden|auto|scroll|clip|visible)$/.exec(token);
      if (m) {
        x = m[1];
        y = m[1];
        continue;
      }
      m = /^overflow-x-(hidden|auto|scroll|clip|visible)$/.exec(token);
      if (m) {
        x = m[1];
        continue;
      }
      m = /^overflow-y-(hidden|auto|scroll|clip|visible)$/.exec(token);
      if (m) {
        y = m[1];
        continue;
      }
      if (token === 'truncate' || /^line-clamp-\d+$/.test(token)) {
        x = 'hidden';
        y = 'hidden';
      }
    }
    if (style) {
      if (style.overflow) {
        const parts = style.overflow.trim().split(/\s+/);
        x = parts[0];
        y = parts[1] ?? parts[0];
      }
      if (style.overflowX) x = style.overflowX;
      if (style.overflowY) y = style.overflowY;
    }
    return { x, y };
  }

  /** Scroll containers resolve `min-width/height: auto` to 0 for themselves. */
  isScrollContainer(el: Element): boolean {
    const { x, y } = this.overflow(el);
    return SCROLLING_OVERFLOW.has(x) || SCROLLING_OVERFLOW.has(y);
  }

  scrollsXByDesign(el: Element): boolean {
    return SCROLL_BY_DESIGN.has(this.overflow(el).x);
  }

  scrollsYByDesign(el: Element): boolean {
    return SCROLL_BY_DESIGN.has(this.overflow(el).y);
  }

  hasMinWidthZero(el: Element): boolean {
    const { classes, style } = this.info(el);
    if (classes.has('min-w-0')) return true;
    return style?.minWidth === '0' || style?.minWidth === '0px';
  }

  hasMinHeightZero(el: Element): boolean {
    const { classes, style } = this.info(el);
    if (classes.has('min-h-0')) return true;
    return style?.minHeight === '0' || style?.minHeight === '0px';
  }

  /** Whether a definite width / max-width caps the item's automatic minimum size. */
  hasWidthCap(el: Element): boolean {
    const { classes, style } = this.info(el);
    for (const token of classes) {
      if (/^(?:w|max-w)-(?:auto|max|min|fit|none)$/.test(token)) continue;
      if (/^(?:w|max-w)-/.test(token)) return true;
    }
    if (style) {
      for (const value of [style.width, style.maxWidth]) {
        if (value && !/^(?:auto|none|max-content|min-content|fit-content)$/.test(value)) {
          return true;
        }
      }
    }
    return false;
  }

  hasHeightCap(el: Element): boolean {
    const { classes, style } = this.info(el);
    for (const token of classes) {
      if (/^(?:h|max-h)-(?:auto|max|min|fit|none|full|screen|dvh|svh|lvh)$/.test(token)) continue;
      if (/^(?:h|max-h)-/.test(token)) return true;
    }
    if (style) {
      for (const value of [style.height, style.maxHeight]) {
        if (value && /^\d+(?:\.\d+)?(?:px|rem|em)$/.test(value)) return true;
      }
    }
    return false;
  }

  /**
   * Fixed px contribution of an element to its ancestors' intrinsic width, or `null` when the
   * contribution is content-based. Percentages are content-based for intrinsic sizing.
   */
  fixedWidthPx(el: Element): { px: number; kind: 'width' | 'max' } | null {
    const { classes, style } = this.info(el);
    if (style) {
      const w = parseCssLengthPx(style.width) ?? parseCssLengthPx(style.minWidth);
      if (w !== null) return { px: w, kind: 'width' };
      const mw = parseCssLengthPx(style.maxWidth);
      if (mw !== null) return { px: mw, kind: 'max' };
    }
    for (const token of classes) {
      const w = parseTailwindWidthPx(token, 'w');
      if (w !== null) return { px: w, kind: 'width' };
    }
    for (const token of classes) {
      const mw = parseTailwindWidthPx(token, 'max-w');
      if (mw !== null) return { px: mw, kind: 'max' };
    }
    return null;
  }

  isShrinkZero(el: Element): boolean {
    const { classes, style } = this.info(el);
    if (classes.has('shrink-0') || classes.has('flex-shrink-0') || classes.has('flex-none')) {
      return true;
    }
    return style?.flexShrink === '0';
  }

  /**
   * `0 < flex-shrink < 1`: when such an item is the last one still able to shrink, the flex
   * algorithm only removes that fraction of the overflow, so the item keeps overflowing.
   */
  hasFractionalShrink(el: Element): boolean {
    const { classes, style } = this.info(el);
    for (const token of classes) {
      const m = /^(?:flex-)?shrink-\[(\d*\.?\d+)\]$/.exec(token);
      if (m) {
        const n = Number(m[1]);
        if (n > 0 && n < 1) return true;
      }
    }
    if (style?.flexShrink) {
      const n = Number(style.flexShrink);
      if (n > 0 && n < 1) return true;
    }
    return false;
  }

  grows(el: Element): boolean {
    const { classes, style } = this.info(el);
    for (const token of classes) {
      if (token === 'flex-1' || token === 'flex-auto' || token === 'grow' || token === 'flex-grow') {
        return true;
      }
      if (/^grow-(?:[1-9]\d*|\[[^\]]+\])$/.test(token)) return true;
    }
    if (style) {
      if (style.flexGrow && Number(style.flexGrow) > 0) return true;
      if (style.flex && /^\s*[1-9]/.test(style.flex)) return true;
    }
    return false;
  }

  /** Whether text in this element can break anywhere (inherited `word-break` / `overflow-wrap`). */
  breaksAnywhere(el: Element | null): boolean {
    if (!el) return false;
    const cached = this.breakableCache.get(el);
    if (cached !== undefined) return cached;
    const { classes, style } = this.info(el);
    let result: boolean;
    if (
      classes.has('break-all') ||
      classes.has('wrap-anywhere') ||
      classes.has('[overflow-wrap:anywhere]') ||
      classes.has('[word-break:break-all]') ||
      style?.wordBreak === 'break-all' ||
      style?.overflowWrap === 'anywhere'
    ) {
      result = true;
    } else if (classes.has('break-normal') || classes.has('break-keep')) {
      result = false;
    } else {
      result = this.breaksAnywhere(el.parentElement);
    }
    this.breakableCache.set(el, result);
    return result;
  }

  /** Whether this element itself establishes non-wrapping text. */
  isNoWrapMarker(el: Element): boolean {
    const { classes, style } = this.info(el);
    if (
      classes.has('whitespace-pre-wrap') ||
      classes.has('whitespace-normal') ||
      classes.has('whitespace-pre-line') ||
      classes.has('whitespace-break-spaces')
    ) {
      return false;
    }
    if (
      classes.has('whitespace-pre') ||
      classes.has('whitespace-nowrap') ||
      classes.has('text-nowrap') ||
      classes.has('truncate')
    ) {
      return true;
    }
    const ws = style?.whiteSpace;
    if (ws === 'pre' || ws === 'nowrap') return true;
    if (ws === 'pre-wrap' || ws === 'normal' || ws === 'pre-line' || ws === 'break-spaces') {
      return false;
    }
    return el.tagName === 'PRE';
  }

  isMaxContentMarker(el: Element): boolean {
    const { classes, style } = this.info(el);
    if (classes.has('w-max') || classes.has('min-w-max')) return true;
    return style?.width === 'max-content' || style?.minWidth === 'max-content';
  }

  /** Whether the element on its own forces a wide intrinsic width. */
  isWideSelf(el: Element): boolean {
    const fixed = this.fixedWidthPx(el);
    if (fixed && fixed.kind === 'width' && fixed.px >= WIDE_FIXED_PX) return true;

    if (this.isNoWrapMarker(el)) {
      const longestLine = this.inFlowText(el)
        .split('\n')
        .reduce((max, line) => Math.max(max, line.length), 0);
      if (longestLine >= WIDE_TEXT_CHARS) return true;
    }
    if (this.isMaxContentMarker(el) && this.inFlowText(el).trim().length >= WIDE_TEXT_CHARS) {
      return true;
    }
    if (!this.breaksAnywhere(el)) {
      for (const node of Array.from(el.childNodes)) {
        if (node.nodeType === 3 && NO_BREAK_RUN_RE.test(node.textContent ?? '')) return true;
      }
    }
    return false;
  }

  /** First descendant (or self) whose intrinsic width propagates as wide content. */
  findWideContent(el: Element): Element | null {
    if (this.wideCache.has(el)) return this.wideCache.get(el) ?? null;
    let result: Element | null = null;
    if (!this.isSkippedSubtree(el) && !this.isOutOfFlow(el)) {
      const fixed = this.fixedWidthPx(el);
      if (fixed && fixed.kind === 'width' && fixed.px >= WIDE_FIXED_PX) {
        result = el;
      } else if (!(fixed && fixed.px < WIDE_FIXED_PX)) {
        // Elements with a fixed width / max-width below the threshold cap their contribution.
        if (this.isWideSelf(el)) {
          result = el;
        } else {
          for (const child of Array.from(el.children)) {
            const hit = this.findWideContent(child);
            if (hit) {
              result = hit;
              break;
            }
          }
        }
      }
    }
    this.wideCache.set(el, result);
    return result;
  }

  /** Wide content of a flex item, honouring that `shrink-0` items size to max-content. */
  findItemWideContent(item: Element): Element | null {
    if (this.isWideSelf(item)) return item;
    if (this.isShrinkZero(item) && this.inFlowText(item).trim().length >= WIDE_TEXT_CHARS) {
      return item;
    }
    for (const child of Array.from(item.children)) {
      const hit = this.findWideContent(child);
      if (hit) return hit;
    }
    return null;
  }

  findVerticalScrollDescendant(el: Element): Element | null {
    if (this.verticalScrollCache.has(el)) return this.verticalScrollCache.get(el) ?? null;
    let result: Element | null = null;
    if (!this.isSkippedSubtree(el) && !this.isOutOfFlow(el) && !this.hasHeightCap(el)) {
      if (this.scrollsYByDesign(el)) {
        result = el;
      } else {
        for (const child of Array.from(el.children)) {
          const hit = this.findVerticalScrollDescendant(child);
          if (hit) {
            result = hit;
            break;
          }
        }
      }
    }
    this.verticalScrollCache.set(el, result);
    return result;
  }

  findItemVerticalScroll(item: Element): Element | null {
    for (const child of Array.from(item.children)) {
      const hit = this.findVerticalScrollDescendant(child);
      if (hit) return hit;
    }
    return null;
  }

  hasUnsafeFrTracks(el: Element): boolean {
    const { classes, style } = this.info(el);
    const templates: string[] = [];
    for (const token of classes) {
      const m = /^grid-cols-\[(.+)\]$/.exec(token);
      if (m) templates.push(m[1].replace(/_/g, ' '));
    }
    if (style?.gridTemplateColumns) templates.push(style.gridTemplateColumns);
    return templates.some((tpl) => {
      const withoutSafe = tpl.replace(/minmax\(\s*0(?:px)?\s*,[^)]*\)/g, '');
      return /\bfr\b|\dfr/.test(withoutSafe);
    });
  }

  inFlowChildren(el: Element): Element[] {
    return Array.from(el.children).filter((c) => !this.isSkippedSubtree(c) && !this.isOutOfFlow(c));
  }

  /** `max-width` / `truncate` on a cell of an auto-layout table has no effect in browsers. */
  isIneffectiveCellCap(el: Element): boolean {
    if (el.tagName !== 'TD' && el.tagName !== 'TH') return false;
    const { classes, style } = this.info(el);
    const capped =
      classes.has('truncate') ||
      Array.from(classes).some((c) => /^max-w-/.test(c)) ||
      Boolean(style?.maxWidth);
    if (!capped) return false;
    const table = el.closest('table');
    if (!table) return false;
    const tableInfo = this.info(table);
    return !(tableInfo.classes.has('table-fixed') || tableInfo.style?.tableLayout === 'fixed');
  }

  centersAlongScrollingAxis(el: Element): boolean {
    if (!this.isScrollContainer(el)) return false;
    const { classes } = this.info(el);
    const sx = this.scrollsXByDesign(el);
    const sy = this.scrollsYByDesign(el);
    if (this.isFlex(el)) {
      const column = this.isColumn(el);
      const mainCentered = classes.has('justify-center') || classes.has('place-content-center');
      const crossCentered = classes.has('items-center') || classes.has('place-items-center');
      const mainScrolls = column ? sy : sx;
      const crossScrolls = column ? sx : sy;
      return (mainCentered && mainScrolls) || (crossCentered && crossScrolls);
    }
    if (this.isGrid(el)) {
      return (
        (sx || sy) &&
        (classes.has('justify-center') ||
          classes.has('content-center') ||
          classes.has('place-content-center'))
      );
    }
    return false;
  }

  collect(root: Element): LayoutViolation[] {
    const violations: LayoutViolation[] = [];
    const visit = (el: Element, insideXScroll: boolean, insideYScroll: boolean) => {
      if (this.isSkippedSubtree(el)) return;
      const selfX = insideXScroll || this.scrollsXByDesign(el);
      const selfY = insideYScroll || this.scrollsYByDesign(el);

      if (this.centersAlongScrollingAxis(el)) {
        violations.push({
          rule: 'scroll-centered-overflow',
          element: el,
          container: el.parentElement ?? el,
          trigger: null,
        });
      }

      if (this.isIneffectiveCellCap(el)) {
        violations.push({
          rule: 'table-cell-max-width',
          element: el,
          container: el.closest('table') ?? el,
          trigger: null,
        });
      }

      if (this.isFlex(el)) {
        const column = this.isColumn(el);
        for (const child of this.inFlowChildren(el)) {
          if (!column && !selfX) {
            if (
              !this.isScrollContainer(child) &&
              !this.hasMinWidthZero(child) &&
              !this.hasWidthCap(child)
            ) {
              const trigger = this.findItemWideContent(child);
              if (trigger) {
                violations.push({ rule: 'flex-row-min-width', element: child, container: el, trigger });
              }
            } else if (this.hasFractionalShrink(child) && !this.hasWidthCap(child)) {
              const trigger = this.findItemWideContent(child);
              if (trigger) {
                violations.push({ rule: 'flex-fractional-shrink', element: child, container: el, trigger });
              }
            }
          }
          if (column && !selfY) {
            if (
              this.grows(child) &&
              !this.isScrollContainer(child) &&
              !this.hasMinHeightZero(child) &&
              !this.hasHeightCap(child)
            ) {
              const trigger = this.findItemVerticalScroll(child);
              if (trigger) {
                violations.push({ rule: 'flex-col-min-height', element: child, container: el, trigger });
              }
            }
          }
        }
      } else if (this.isGrid(el) && !selfX && this.hasUnsafeFrTracks(el)) {
        for (const child of this.inFlowChildren(el)) {
          if (this.isScrollContainer(child) || this.hasMinWidthZero(child)) continue;
          const trigger = this.findItemWideContent(child);
          if (trigger) {
            violations.push({ rule: 'grid-track-min-width', element: child, container: el, trigger });
          }
        }
      }

      for (const child of Array.from(el.children)) {
        visit(child, selfX, selfY);
      }

      // A frame is a replaced box of its own size: its document is a separate layout root that
      // can never widen the frame, but must itself respect the same invariants.
      if (el.tagName === 'IFRAME') {
        const inner = frameBodyOf(el);
        if (inner) visit(inner, false, false);
      }
    };
    visit(root, false, false);
    return violations;
  }
}

function parseCssLengthPx(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^(\d+(?:\.\d+)?)(px|rem|em|ch)$/.exec(value.trim());
  if (!m) return null;
  const n = Number(m[1]);
  switch (m[2]) {
    case 'px':
      return n;
    case 'rem':
    case 'em':
      return n * REM_PX;
    default:
      return n * CH_PX;
  }
}

function parseTailwindWidthPx(token: string, prefix: 'w' | 'max-w'): number | null {
  if (!token.startsWith(`${prefix}-`)) return null;
  const rest = token.slice(prefix.length + 1);
  if (rest === 'px') return 1;
  if (/^\d+(?:\.\d+)?$/.test(rest)) return Number(rest) * SPACING_PX;
  if (prefix === 'max-w' && rest in NAMED_MAX_WIDTH_PX) return NAMED_MAX_WIDTH_PX[rest];
  const arbitrary = /^\[(.+)\]$/.exec(rest);
  if (arbitrary) return parseCssLengthPx(arbitrary[1]);
  return null;
}

const RULE_HINTS: Record<LayoutRule, string> = {
  'flex-row-min-width': 'add `min-w-0` (or `overflow-hidden`) to the flex item',
  'flex-fractional-shrink':
    'flex-shrink below 1 only absorbs part of the overflow; use `shrink` (1) or a larger factor',
  'flex-col-min-height': 'add `min-h-0` to the growing flex item',
  'grid-track-min-width': 'add `min-w-0` to the grid item or use `minmax(0,1fr)` tracks',
  'scroll-centered-overflow': 'use `justify-center-safe` / `items-center-safe` or `m-auto` on the child',
  'table-cell-max-width':
    'move `max-w-*` / `truncate` to an inner <div> of the cell, or use `table-fixed`',
};

function describeElement(el: Element): string {
  const testId = el.getAttribute('data-testid');
  const cls = el.getAttribute('class') ?? '';
  const clsPreview = cls.length > 120 ? `${cls.slice(0, 117)}...` : cls;
  return `<${el.tagName.toLowerCase()}${testId ? ` data-testid="${testId}"` : ''}${
    clsPreview ? ` class="${clsPreview}"` : ''
  }>`;
}

export function formatLayoutViolation(v: LayoutViolation): string {
  const lines = [
    `[${v.rule}] ${RULE_HINTS[v.rule]}`,
    `  element:   ${describeElement(v.element)}`,
    `  container: ${describeElement(v.container)}`,
  ];
  if (v.trigger) {
    const text = (v.trigger.textContent ?? '').replace(/\s+/g, ' ').trim();
    lines.push(
      `  trigger:   ${describeElement(v.trigger)}${text ? ` "${text.slice(0, 48)}${text.length > 48 ? '...' : ''}"` : ''}`,
    );
  }
  return lines.join('\n');
}

export function findLayoutViolations(root: Element): LayoutViolation[] {
  return new LayoutAnalyzer().collect(root);
}

export function assertNoLayoutViolations(root: Element = document.body): void {
  const violations = findLayoutViolations(root);
  if (violations.length === 0) return;
  throw new Error(
    `Layout invariant violated (${violations.length}). Content can overflow its container in a real browser:\n\n${violations
      .map(formatLayoutViolation)
      .join('\n\n')}`,
  );
}
