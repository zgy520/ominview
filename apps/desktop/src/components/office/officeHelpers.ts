import { buildOfficeMediaAssetUrl } from '../../services/engineClient';
import type { OfficeTabViewState } from '../../types/engine';

export function colIndexToLetters(col: number): string {
  let n = col + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function rewriteOfficeMediaHtml(rawHtml: string, docId: number): string {
  return rawHtml.replace(/data-ov-media="([A-Za-z0-9_.-]+)"/g, (_match, mediaId: string) => {
    const url = buildOfficeMediaAssetUrl(docId, mediaId);
    return `src="${url}"`;
  });
}

export function readCssVar(el: HTMLElement | null, name: string, fallback: string): string {
  if (!el || typeof getComputedStyle === 'undefined') return fallback;
  const val = getComputedStyle(el).getPropertyValue(name).trim();
  return val || fallback;
}

export function parsePersistedOfficeState(
  raw: Record<string, unknown> | null | undefined,
): OfficeTabViewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const nonNegInt = (v: unknown, def: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : def;
  return {
    sheetIndex: nonNegInt(raw.sheetIndex, 0),
    selectedRow: nonNegInt(raw.selectedRow, 0),
    selectedCol: nonNegInt(raw.selectedCol, 0),
    freezeHeader: typeof raw.freezeHeader === 'boolean' ? raw.freezeHeader : true,
    slideIndex: nonNegInt(raw.slideIndex, 0),
    outlineOpen: typeof raw.outlineOpen === 'boolean' ? raw.outlineOpen : true,
    paragraphIndex: nonNegInt(raw.paragraphIndex, 0),
    docxWidthMode:
      raw.docxWidthMode === 'standard' ||
      raw.docxWidthMode === 'wide' ||
      raw.docxWidthMode === 'full'
        ? raw.docxWidthMode
        : undefined,
  };
}
