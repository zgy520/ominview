import type {
  SheetCellStyle,
  SheetFormulaCell,
  SheetMergeRange,
  SheetRangeResponse,
} from '../../types/office';

export const CHUNK_ROWS = 64;
export const CHUNK_COLS = 24;
const MAX_CHUNKS = 24;

export interface CellSelectionRange {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export interface NormalizedSelection {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export function normalizeSelection(sel: CellSelectionRange): NormalizedSelection {
  return {
    r0: Math.min(sel.startRow, sel.endRow),
    c0: Math.min(sel.startCol, sel.endCol),
    r1: Math.max(sel.startRow, sel.endRow),
    c1: Math.max(sel.startCol, sel.endCol),
  };
}

export function serializeSelectionTsv(
  sel: NormalizedSelection,
  getCellText: (r: number, c: number) => string,
): string {
  const rowCap = Math.min(sel.r1, sel.r0 + 2000);
  const colCap = Math.min(sel.c1, sel.c0 + 200);
  const lines: string[] = [];
  for (let r = sel.r0; r <= rowCap; r += 1) {
    const cols: string[] = [];
    for (let c = sel.c0; c <= colCap; c += 1) {
      const raw = getCellText(r, c);
      if (raw.includes('\t') || raw.includes('\n') || raw.includes('"')) {
        cols.push(`"${raw.replaceAll('"', '""')}"`);
      } else {
        cols.push(raw);
      }
    }
    lines.push(cols.join('\t'));
  }
  return lines.join('\n');
}

export interface SelectionStats {
  cellCount: number;
  numericCount: number;
  sum: number;
  avg: number;
}

export function computeSelectionStats(
  sel: NormalizedSelection,
  getCellText: (r: number, c: number) => string,
): SelectionStats {
  const totalCells = (sel.r1 - sel.r0 + 1) * (sel.c1 - sel.c0 + 1);
  if (totalCells <= 1 || totalCells > 5000) {
    return { cellCount: totalCells, numericCount: 0, sum: 0, avg: 0 };
  }
  let nonEmptyCount = 0;
  let numericCount = 0;
  let sum = 0;
  for (let r = sel.r0; r <= sel.r1; r += 1) {
    for (let c = sel.c0; c <= sel.c1; c += 1) {
      const raw = getCellText(r, c).trim();
      if (!raw) continue;
      nonEmptyCount += 1;
      const cleaned = raw.replaceAll(',', '').replace(/^[$¥€£]/, '').replace(/%$/, '');
      if (cleaned !== '' && Number.isFinite(Number(cleaned))) {
        const num = Number(cleaned);
        numericCount += 1;
        sum += raw.endsWith('%') ? num / 100 : num;
      }
    }
  }
  return {
    cellCount: nonEmptyCount,
    numericCount,
    sum,
    avg: numericCount > 0 ? sum / numericCount : 0,
  };
}

export class SpreadsheetChunkCache {
  private chunks = new Map<string, SheetRangeResponse>();
  private keyPrefix = '';

  reset(docId: number, sheetIndex: number): void {
    const nextPrefix = `${docId}:${sheetIndex}:`;
    if (nextPrefix !== this.keyPrefix) {
      this.chunks.clear();
      this.keyPrefix = nextPrefix;
    }
  }

  private chunkKey(chunkR: number, chunkC: number): string {
    return `${this.keyPrefix}${chunkR}:${chunkC}`;
  }

  put(res: SheetRangeResponse): void {
    const cr = Math.floor(res.row_start / CHUNK_ROWS);
    const cc = Math.floor(res.col_start / CHUNK_COLS);
    const key = this.chunkKey(cr, cc);
    if (this.chunks.has(key)) {
      this.chunks.delete(key);
    } else if (this.chunks.size >= MAX_CHUNKS) {
      const oldest = this.chunks.keys().next().value;
      if (oldest !== undefined) this.chunks.delete(oldest);
    }
    this.chunks.set(key, res);
  }

  getChunkForCell(row: number, col: number): SheetRangeResponse | undefined {
    const cr = Math.floor(row / CHUNK_ROWS);
    const cc = Math.floor(col / CHUNK_COLS);
    const key = this.chunkKey(cr, cc);
    const hit = this.chunks.get(key);
    if (hit) {
      this.chunks.delete(key);
      this.chunks.set(key, hit);
    }
    return hit;
  }

  getCell(
    row: number,
    col: number,
  ): { text: string; cellType: number; style?: SheetCellStyle; formula?: string } {
    const chunk = this.getChunkForCell(row, col);
    if (!chunk) return { text: '', cellType: 0 };
    const lr = row - chunk.row_start;
    const lc = col - chunk.col_start;
    if (lr < 0 || lr >= chunk.rows.length) return { text: '', cellType: 0 };
    const text = chunk.rows[lr]?.[lc] ?? '';
    const cellType = chunk.cell_types?.[lr]?.[lc] ?? (text ? 1 : 0);
    const styleIdx = chunk.cell_styles?.[lr]?.[lc] ?? 0;
    const style = chunk.styles?.[styleIdx];
    const formula = chunk.formulas?.find((f: SheetFormulaCell) => f.row === row && f.col === col)?.formula;
    return { text, cellType, style, formula };
  }

  collectMerges(): SheetMergeRange[] {
    const seen = new Set<string>();
    const out: SheetMergeRange[] = [];
    for (const chunk of this.chunks.values()) {
      for (const m of chunk.merges ?? []) {
        const k = `${m.start_row}:${m.start_col}:${m.end_row}:${m.end_col}`;
        if (!seen.has(k)) {
          seen.add(k);
          out.push(m);
        }
      }
    }
    return out;
  }
}
