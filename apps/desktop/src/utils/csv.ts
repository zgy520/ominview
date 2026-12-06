/** Parses RFC 4180 CSV/TSV lines into tabular rows for lightweight read-only preview. */
export function parseDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

export function parseCsvViewport(lines: string[], isTsv = false): string[][] {
  const delimiter = isTsv ? '\t' : ',';
  return lines.map((line) => parseDelimitedLine(line, delimiter));
}

export function resolveCsvColumnCount(header: string[] | null, rows: string[][]): number {
  let maxCols = header ? header.length : 0;
  for (const row of rows) {
    if (row.length > maxCols) maxCols = row.length;
  }
  return maxCols;
}
