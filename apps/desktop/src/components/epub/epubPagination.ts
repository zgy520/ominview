import {
  EPUB_TYPOGRAPHY_VERSION,
  type EpubFontFamily,
  type EpubFontWeight,
  type EpubFootnoteDisplay,
  type EpubLayoutMode,
  type EpubMeasureWidth,
  type EpubParagraphSpacing,
  type EpubStyleMode,
  type EpubTabViewState,
  type EpubTextAlign,
  type EpubTocItem,
  type EpubVerticalStepMode,
  type EpubWritingMode,
  type EpubWritingModeSource,
} from '../../types/epub';
import { ownerDocumentOf } from './epubDom';

export const DEFAULT_EPUB_FONT_SIZE = 17;
export const LINE_HEIGHTS = [1.45, 1.75, 2.05] as const;
export const MARGIN_VALUES = [20, 40, 68] as const;
export const COLUMN_GAP = 48;

export interface VerticalLineAnchor {
  blockIndex: number;
  charOffset: number;
  intraBlockRatio: number;
}

export function formatEpubCfi(
  spineIndex: number,
  blockIndex: number,
  charOffset?: number | null,
): string {
  const step = (spineIndex + 1) * 2;
  if (typeof charOffset === 'number' && charOffset > 0) {
    return `epubcfi(/6/${step}!/4/${blockIndex}:${charOffset})`;
  }
  return `epubcfi(/6/${step}!/4/${blockIndex})`;
}

export function parsePersistedEpubState(
  raw: Record<string, unknown> | null | undefined,
): EpubTabViewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const spineIndex =
    typeof raw.spineIndex === 'number' && Number.isFinite(raw.spineIndex)
      ? Math.max(0, Math.floor(raw.spineIndex))
      : 0;
  const blockIndex =
    typeof raw.blockIndex === 'number' && Number.isFinite(raw.blockIndex)
      ? Math.max(0, Math.floor(raw.blockIndex))
      : 0;
  const layout: EpubLayoutMode =
    raw.layout === 'scroll' || raw.layout === 'single' || raw.layout === 'spread'
      ? raw.layout
      : 'scroll';
  const writingMode: EpubWritingMode =
    raw.writingMode === 'horizontal' || raw.writingMode === 'vertical'
      ? raw.writingMode
      : 'horizontal';
  const verticalStepMode: EpubVerticalStepMode =
    raw.verticalStepMode === 'line' || raw.verticalStepMode === 'page'
      ? raw.verticalStepMode
      : 'page';
  const fontSize =
    typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize)
      ? Math.min(30, Math.max(12, Math.round(raw.fontSize)))
      : DEFAULT_EPUB_FONT_SIZE;
  const lineHeight =
    typeof raw.lineHeight === 'number' && Number.isFinite(raw.lineHeight)
      ? raw.lineHeight
      : 1.75;
  const marginLevel =
    typeof raw.marginLevel === 'number' && Number.isFinite(raw.marginLevel)
      ? Math.min(2, Math.max(0, Math.floor(raw.marginLevel)))
      : 1;
  const typographyVersion =
    typeof raw.typographyVersion === 'number' && Number.isFinite(raw.typographyVersion)
      ? raw.typographyVersion
      : 1;
  const storedFamily: EpubFontFamily | null =
    raw.fontFamily === 'publisher' ||
    raw.fontFamily === 'serif' ||
    raw.fontFamily === 'sans' ||
    raw.fontFamily === 'system_sans' ||
    raw.fontFamily === 'mono'
      ? raw.fontFamily
      : null;
  // Before version 2 `serif` was the default every book started with, not a reader's choice.
  const fontFamily: EpubFontFamily =
    storedFamily === null ||
    (storedFamily === 'serif' && typographyVersion < EPUB_TYPOGRAPHY_VERSION)
      ? 'publisher'
      : storedFamily;
  const styleMode: EpubStyleMode =
    raw.styleMode === 'clean' || raw.styleMode === 'publisher' ? raw.styleMode : 'publisher';
  const textAlign: EpubTextAlign =
    raw.textAlign === 'justify' || raw.textAlign === 'start' || raw.textAlign === 'auto'
      ? raw.textAlign
      : 'auto';
  const hyphens = typeof raw.hyphens === 'boolean' ? raw.hyphens : false;
  const orphanTighten = typeof raw.orphanTighten === 'boolean' ? raw.orphanTighten : true;
  const measureWidth: EpubMeasureWidth =
    raw.measureWidth === 'narrow' || raw.measureWidth === 'wide' || raw.measureWidth === 'normal'
      ? raw.measureWidth
      : 'normal';
  const paragraphSpacing: EpubParagraphSpacing =
    raw.paragraphSpacing === 'compact' || raw.paragraphSpacing === 'relaxed'
      ? raw.paragraphSpacing
      : 'normal';
  const fontWeight: EpubFontWeight = raw.fontWeight === 'medium' ? 'medium' : 'normal';
  const codeLineNumbers = typeof raw.codeLineNumbers === 'boolean' ? raw.codeLineNumbers : false;
  const footnoteDisplay: EpubFootnoteDisplay = raw.footnoteDisplay === 'inline' ? 'inline' : 'popup';
  const splitSpineIndex =
    typeof raw.splitSpineIndex === 'number' && Number.isFinite(raw.splitSpineIndex)
      ? Math.max(0, Math.floor(raw.splitSpineIndex))
      : null;
  const tocOpen = typeof raw.tocOpen === 'boolean' ? raw.tocOpen : false;
  const pageIndex =
    typeof raw.pageIndex === 'number' && Number.isFinite(raw.pageIndex)
      ? Math.max(0, Math.floor(raw.pageIndex))
      : 0;
  const writingModeSource: EpubWritingModeSource | undefined =
    raw.writingModeSource === 'auto' || raw.writingModeSource === 'user'
      ? raw.writingModeSource
      : undefined;
  return {
    spineIndex,
    blockIndex,
    layout,
    writingMode,
    ...(writingModeSource ? { writingModeSource } : {}),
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
    typographyVersion: EPUB_TYPOGRAPHY_VERSION,
    splitSpineIndex,
    tocOpen,
    pageIndex,
  };
}

/**
 * Captures the first visible `[data-ov-block]` index in `stage` synchronously from current DOM
 * geometry so mode/direction switches never depend on laggy React state or get clobbered by
 * subsequent programmatic scroll resets.
 */
export function captureVisibleBlockIndex(
  stage: HTMLElement,
  article: HTMLElement,
  writingMode: EpubWritingMode,
  isPaginated: boolean,
  fallbackBlockIndex: number,
): number {
  const blocks = article.querySelectorAll<HTMLElement>('[data-ov-block]');
  const len = blocks.length;
  if (len === 0) return fallbackBlockIndex;
  const stageRect = stage.getBoundingClientRect();
  if (stageRect.width <= 0 && stageRect.height <= 0) return fallbackBlockIndex;

  const isVisible = (rect: DOMRect): boolean => {
    if (rect.width <= 0 && rect.height <= 0) return false;
    if (writingMode === 'vertical') {
      return rect.right >= stageRect.left + 2 && rect.left <= stageRect.right - 2;
    }
    if (isPaginated) {
      return (
        rect.right > stageRect.left + 2 &&
        rect.left < stageRect.right - 2 &&
        rect.bottom > stageRect.top + 2
      );
    }
    return rect.bottom >= stageRect.top + 4;
  };

  let scanStart = 0;
  if (len >= 64) {
    // Binary search for the first block that has NOT completely scrolled past the leading edge,
    // reducing 7,000+ block chapters from O(N) layout queries to O(log N).
    let lo = 0;
    let hi = len - 1;
    let candidate = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const rect = blocks[mid].getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) {
        lo = mid + 1;
        continue;
      }
      const pastOrInView =
        writingMode === 'vertical'
          ? rect.left <= stageRect.right - 2
          : isPaginated
            ? rect.right > stageRect.left + 2
            : rect.bottom >= stageRect.top + 4;
      if (pastOrInView) {
        candidate = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    scanStart = Math.max(0, candidate - 8);
  }

  let fallbackSpanningBlock: number | null = null;
  for (let i = scanStart; i < len; i += 1) {
    const el = blocks[i];
    const rect = el.getBoundingClientRect();
    if (isVisible(rect)) {
      const parsed = Number(el.getAttribute('data-ov-block'));
      const blockNum = Number.isNaN(parsed) ? fallbackBlockIndex : parsed;
      if (isPaginated && writingMode === 'horizontal') {
        const rects = typeof el.getClientRects === 'function' ? Array.from(el.getClientRects()) : [];
        const startsInView =
          rects.length > 0
            ? rects.some(
                (cr) =>
                  (cr.width > 0 || cr.height > 0) &&
                  cr.left >= stageRect.left - 8 &&
                  cr.left < stageRect.right - 2 &&
                  cr.bottom > stageRect.top + 2,
              ) && rects[0].left >= stageRect.left - 8
            : rect.left >= stageRect.left - 8;
        if (!startsInView) {
          if (fallbackSpanningBlock === null) fallbackSpanningBlock = blockNum;
          continue;
        }
      }
      return blockNum;
    }
  }
  return fallbackSpanningBlock ?? fallbackBlockIndex;
}

/**
 * Computes the column-container height for paginated EPUB reading: leaves a small integer-aligned
 * vertical safety band (`paddingBlock` inside `article` handles ascender/descender clearance)
 * while respecting minimum reader dimensions.
 */
export function computePaginatedColumnHeight(
  stageHeightPx: number,
  fontSizePx: number,
  lineHeightRatio: number,
): number {
  const safeH = Math.max(240, Math.floor(stageHeightPx));
  const linePx = Math.max(16, fontSizePx * lineHeightRatio);
  const verticalPad = 8; // 4px top + 4px bottom inside article
  const usable = Math.max(linePx, safeH - verticalPad);
  const fullLines = Math.floor(usable / linePx);
  if (fullLines < 4) {
    return safeH;
  }
  const quantized = Math.floor(fullLines * linePx) + verticalPad;
  // Never shrink by more than one line height; keep within [240, safeH].
  return Math.max(240, Math.min(safeH, quantized));
}

export function resolvePageScrollLeft(
  targetPage: number,
  pageStride: number,
  writingMode: EpubWritingMode,
): number {
  const offset = Math.max(0, targetPage) * pageStride;
  return writingMode === 'vertical' ? -offset : offset;
}

export function resolvePageFromScrollLeft(
  scrollLeft: number,
  pageStride: number,
  totalPages: number,
): number {
  if (pageStride <= 0 || totalPages <= 1) return 0;
  const absOffset = Math.abs(scrollLeft);
  return Math.max(0, Math.min(totalPages - 1, Math.round(absOffset / pageStride)));
}

export function computeBookProgressPercent(
  spine: ReadonlyArray<{ byte_len?: number }>,
  spineIndex: number,
  intraChapterRatio: number,
): number {
  if (spine.length === 0) return 0;
  const clampedIntra = Math.min(1, Math.max(0, intraChapterRatio));
  const weights = spine.map((s) => (typeof s.byte_len === 'number' && s.byte_len > 0 ? s.byte_len : 0));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  if (totalWeight <= 0) {
    const uniform = ((spineIndex + clampedIntra) / spine.length) * 100;
    return Math.min(100, Math.max(0, Math.round(uniform)));
  }
  let completed = 0;
  for (let i = 0; i < Math.min(spineIndex, weights.length); i++) {
    completed += weights[i];
  }
  const currentWeight = weights[spineIndex] ?? 0;
  completed += currentWeight * clampedIntra;
  return Math.min(100, Math.max(0, Math.round((completed / totalWeight) * 100)));
}

export function computeMeasureMaxWidth(measureWidth: EpubMeasureWidth): string | undefined {
  switch (measureWidth) {
    case 'narrow':
      return '56ch';
    case 'normal':
      return '68ch';
    case 'wide':
    default:
      return undefined;
  }
}

export interface EpubTocTreeNode {
  index: number;
  item: EpubTocItem;
  children: EpubTocTreeNode[];
}

export function buildEpubTocTree(items: ReadonlyArray<EpubTocItem>): EpubTocTreeNode[] {
  const roots: EpubTocTreeNode[] = [];
  const stack: EpubTocTreeNode[] = [];
  items.forEach((item, index) => {
    const node: EpubTocTreeNode = { index, item, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].item.level >= item.level) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }
    stack.push(node);
  });
  return roots;
}

/**
 * Reader font stack for the chosen family, or `undefined` to leave the article unstyled so the
 * publisher's own `body` font (or the reader's layered default) applies.
 *
 * Only Latin families are named; CJK and other scripts fall through to the generic family, which
 * the WebView resolves per content language (`lang` on the article). Naming a specific CJK font
 * would force, e.g., Simplified Chinese glyph shapes onto Japanese or Traditional Chinese text.
 */
export function computeFontStack(fontFamily: EpubFontFamily): string | undefined {
  switch (fontFamily) {
    case 'publisher':
      return undefined;
    case 'sans':
      return 'Arial, "Helvetica Neue", sans-serif';
    case 'system_sans':
      return 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    case 'mono':
      return '"Cascadia Code", "JetBrains Mono", Consolas, "Courier New", monospace';
    case 'serif':
    default:
      return 'Georgia, serif';
  }
}

function clamp01(val: number): number {
  return Math.min(1, Math.max(0, val));
}

function computeCharOffsetInBlock(blockEl: Element, container: Node, offset: number): number {
  try {
    const preRange = ownerDocumentOf(blockEl).createRange();
    preRange.selectNodeContents(blockEl);
    preRange.setEnd(container, offset);
    return preRange.toString().length;
  } catch {
    return 0;
  }
}

/** Caret at a client point of `ownerDoc` (the chapter's own document). */
function resolvePointCaretRange(ownerDoc: Document, x: number, y: number): Range | null {
  const doc = ownerDoc as Document & {
    caretRangeFromPoint?: (px: number, py: number) => Range | null;
    caretPositionFromPoint?: (
      px: number,
      py: number,
    ) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof doc.caretRangeFromPoint === 'function') {
    return doc.caretRangeFromPoint(x, y);
  }
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (!pos) return null;
    try {
      const r = ownerDoc.createRange();
      r.setStart(pos.offsetNode, pos.offset);
      r.collapse(true);
      return r;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Captures the exact vertical reading line near the right edge of `stage` as a
 * content-relative `(blockIndex, charOffset, intraBlockRatio)` anchor so switching
 * between page-by-page and line-by-line vertical reading never loses the current line.
 */
export function captureVerticalLineAnchor(
  stage: HTMLElement,
  article: HTMLElement,
  fallbackBlockIndex: number,
): VerticalLineAnchor {
  const stageRect = stage.getBoundingClientRect();
  if (stageRect.width <= 0 || stageRect.height <= 0) {
    return { blockIndex: fallbackBlockIndex, charOffset: 0, intraBlockRatio: 0 };
  }

  const probeXs = [stageRect.right - 20, stageRect.right - 36, stageRect.right - 56];
  const probeYs = [
    stageRect.top + 36,
    stageRect.top + stageRect.height * 0.25,
    stageRect.top + stageRect.height * 0.5,
  ];
  for (const x of probeXs) {
    if (x < stageRect.left) continue;
    for (const y of probeYs) {
      if (y > stageRect.bottom) continue;
      const range = resolvePointCaretRange(ownerDocumentOf(article), x, y);
      if (!range) continue;
      const startEl =
        range.startContainer.nodeType === 1
          ? (range.startContainer as Element)
          : range.startContainer.parentElement;
      const blockEl = startEl?.closest('[data-ov-block]');
      if (!blockEl || !article.contains(blockEl)) continue;
      const parsed = Number(blockEl.getAttribute('data-ov-block'));
      const blockIndex = Number.isNaN(parsed) ? fallbackBlockIndex : parsed;
      const charOffset = computeCharOffsetInBlock(blockEl, range.startContainer, range.startOffset);
      const blockRect = blockEl.getBoundingClientRect();
      const intraBlockRatio =
        blockRect.width > 0
          ? clamp01((blockRect.right - stageRect.right) / blockRect.width)
          : 0;
      return { blockIndex, charOffset, intraBlockRatio };
    }
  }

  const blocks = Array.from(article.querySelectorAll<HTMLElement>('[data-ov-block]'));
  const measured = blocks
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter(({ rect }) => (rect.width > 0 || rect.height > 0) && rect.right >= stageRect.left && rect.left <= stageRect.right);

  // Prefer the block actually straddling the right reading edge; otherwise pick the rightmost visible block.
  const target =
    measured.find(({ rect }) => rect.right >= stageRect.right) ??
    measured.sort((a, b) => b.rect.right - a.rect.right)[0];

  if (target) {
    const parsed = Number(target.el.getAttribute('data-ov-block'));
    const blockIndex = Number.isNaN(parsed) ? fallbackBlockIndex : parsed;
    const passed = Math.max(0, target.rect.right - stageRect.right);
    const intraBlockRatio = target.rect.width > 0 ? clamp01(passed / target.rect.width) : 0;
    const textLen = (target.el.textContent ?? '').length;
    const charOffset = Math.round(intraBlockRatio * textLen);
    return { blockIndex, charOffset, intraBlockRatio };
  }

  return { blockIndex: fallbackBlockIndex, charOffset: 0, intraBlockRatio: 0 };
}

function locateCharRangeInBlock(blockEl: HTMLElement, targetCharOffset: number): Range | null {
  const doc = ownerDocumentOf(blockEl);
  const walker = doc.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, targetCharOffset);
  let lastNode: Text | null = null;
  let cur: Node | null;
  while ((cur = walker.nextNode())) {
    const parent = cur.parentElement;
    if (!parent || parent.closest('rt') || parent.closest('rp') || parent.closest('button')) {
      continue;
    }
    const textNode = cur as Text;
    const len = textNode.nodeValue?.length ?? 0;
    if (len === 0) continue;
    lastNode = textNode;
    if (remaining < len) {
      try {
        const r = doc.createRange();
        r.setStart(textNode, remaining);
        r.setEnd(textNode, Math.min(len, remaining + 1));
        return r;
      } catch {
        return null;
      }
    }
    remaining -= len;
  }
  if (lastNode && (lastNode.nodeValue?.length ?? 0) > 0) {
    try {
      const len = lastNode.nodeValue!.length;
      const r = doc.createRange();
      r.setStart(lastNode, Math.max(0, len - 1));
      r.setEnd(lastNode, len);
      return r;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Resolves the positive horizontal pixel distance from the right start edge of `article`
 * to the vertical line identified by `anchor`.
 */
export function resolveVerticalAnchorDistance(
  article: HTMLElement,
  anchor: VerticalLineAnchor,
): number | null {
  const blockEl = article.querySelector<HTMLElement>(`[data-ov-block="${anchor.blockIndex}"]`);
  if (!blockEl) return null;
  const articleRect = article.getBoundingClientRect();
  const blockRect = blockEl.getBoundingClientRect();
  if (articleRect.width <= 0 && blockRect.width <= 0) return null;

  const charRange = locateCharRangeInBlock(blockEl, anchor.charOffset);
  if (charRange && typeof charRange.getBoundingClientRect === 'function') {
    const charRect = charRange.getBoundingClientRect();
    if (charRect.width > 0 || charRect.height > 0) {
      return Math.max(0, articleRect.right - charRect.right);
    }
  }

  const blockStartFromRight = Math.max(0, articleRect.right - blockRect.right);
  return Math.max(0, blockStartFromRight + anchor.intraBlockRatio * blockRect.width);
}
