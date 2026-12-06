import type { TextLineSlice } from '../../../types/engine';

export interface FoldableLineRow {
  line: TextLineSlice;
  stackHeadLine: number | null;
  isStackHead: boolean;
  hiddenStackLines: number;
  totalStackLines: number;
  collapsed: boolean;
}

const STACK_PATTERNS = [
  /^\s+at\s+\S+/, // Java / JS / C# / Kotlin
  /^\s*Caused by:\s*/i, // Java / Kotlin chained cause
  /^\s*Suppressed:\s*/i,
  /^\s*\.\.\.\s+\d+\s+(?:more|common frames omitted)/i, // Java elided frames
  /^\s*File\s+"[^"]+",\s+line\s+\d+/, // Python traceback frame
  /^(?:Traceback \(most recent call last\):|\s+Raise\s+)/,
  /^\t+.+\.(?:go|rs):\d+/, // Go / Rust tab-indented frame
  /^\s*\d+:\s+(?:0x[0-9a-f]+|<unknown>)/i, // Rust backtrace frame
  /^goroutine\s+\d+\s+\[/,
];

export function isStackContinuationLine(text: string): boolean {
  if (!text) return false;
  for (const re of STACK_PATTERNS) {
    if (re.test(text)) return true;
  }
  return false;
}

export function groupStackTraces(
  lines: TextLineSlice[],
  collapsedHeads: ReadonlySet<number>,
  expandedHeads: ReadonlySet<number>,
  foldAll: boolean,
  pinnedLine: number | null = null,
): FoldableLineRow[] {
  const rows: FoldableLineRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const current = lines[i];
    // Look ahead for contiguous stack continuation lines that belong to `current`
    let j = i + 1;
    while (
      j < lines.length &&
      lines[j].line_number === lines[j - 1].line_number + 1 &&
      isStackContinuationLine(lines[j].text)
    ) {
      j += 1;
    }

    const followerCount = j - (i + 1);
    if (followerCount > 0) {
      const headLine = current.line_number;
      const containsPinned =
        pinnedLine !== null &&
        pinnedLine >= headLine &&
        pinnedLine <= lines[j - 1].line_number;
      const collapsed = containsPinned
        ? false
        : foldAll
          ? !expandedHeads.has(headLine)
          : collapsedHeads.has(headLine);
      rows.push({
        line: current,
        stackHeadLine: headLine,
        isStackHead: true,
        hiddenStackLines: collapsed ? followerCount : 0,
        totalStackLines: followerCount,
        collapsed,
      });
      if (!collapsed) {
        for (let k = i + 1; k < j; k++) {
          rows.push({
            line: lines[k],
            stackHeadLine: headLine,
            isStackHead: false,
            hiddenStackLines: 0,
            totalStackLines: 0,
            collapsed: false,
          });
        }
      }
      i = j;
      continue;
    }

    rows.push({
      line: current,
      stackHeadLine: null,
      isStackHead: false,
      hiddenStackLines: 0,
      totalStackLines: 0,
      collapsed: false,
    });
    i += 1;
  }
  return rows;
}
