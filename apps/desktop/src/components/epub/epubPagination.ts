import type {
  EpubFontFamily,
  EpubLayoutMode,
  EpubStyleMode,
  EpubTabViewState,
  EpubWritingMode,
} from '../../types/epub';

export const DEFAULT_EPUB_FONT_SIZE = 17;
export const LINE_HEIGHTS = [1.45, 1.75, 2.05] as const;
export const MARGIN_VALUES = [20, 40, 68] as const;
export const COLUMN_GAP = 48;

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
  const fontFamily: EpubFontFamily =
    raw.fontFamily === 'publisher' ||
    raw.fontFamily === 'serif' ||
    raw.fontFamily === 'sans' ||
    raw.fontFamily === 'mono'
      ? raw.fontFamily
      : 'serif';
  const styleMode: EpubStyleMode =
    raw.styleMode === 'clean' || raw.styleMode === 'publisher' ? raw.styleMode : 'publisher';
  const tocOpen = typeof raw.tocOpen === 'boolean' ? raw.tocOpen : false;
  const pageIndex =
    typeof raw.pageIndex === 'number' && Number.isFinite(raw.pageIndex)
      ? Math.max(0, Math.floor(raw.pageIndex))
      : 0;
  return {
    spineIndex,
    blockIndex,
    layout,
    writingMode,
    fontSize,
    lineHeight,
    marginLevel,
    fontFamily,
    styleMode,
    tocOpen,
    pageIndex,
  };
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

export function computeFontStack(fontFamily: EpubFontFamily): string {
  switch (fontFamily) {
    case 'publisher':
      return 'inherit';
    case 'sans':
      return 'system-ui, "Microsoft YaHei UI", "PingFang SC", sans-serif';
    case 'mono':
      return '"Cascadia Code", "JetBrains Mono", Consolas, "Courier New", monospace';
    case 'serif':
    default:
      return 'Georgia, "Noto Serif CJK SC", "Songti SC", "SimSun", serif';
  }
}
