export interface BracketPosition {
  lineNumber: number;
  charIndex: number;
}

export interface BracketPairMatch {
  open: BracketPosition;
  close: BracketPosition;
}

const OPEN_TO_CLOSE: Record<string, string> = {
  '{': '}',
  '[': ']',
};

const CLOSE_TO_OPEN: Record<string, string> = {
  '}': '{',
  ']': '[',
};

/**
 * Strips characters inside string literals and `//` comments on a single line,
 * returning a boolean mask where `true` means the character is active code/JSON syntax.
 */
function computeCodeMask(line: string): Uint8Array {
  const mask = new Uint8Array(line.length);
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') {
      break;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    mask[i] = 1;
  }
  return mask;
}

/**
 * Finds the matching `{`/`}` or `[`/`]` bracket across a list of visible lines,
 * cleanly ignoring brackets inside strings and line comments.
 */
export function findMatchingBracketInLines(
  lines: Array<{ lineNumber: number; text: string }>,
  targetLineNumber: number,
  targetCharIndex: number,
): BracketPairMatch | null {
  const rowIdx = lines.findIndex((l) => l.lineNumber === targetLineNumber);
  if (rowIdx < 0) return null;
  const lineText = lines[rowIdx].text;
  if (targetCharIndex < 0 || targetCharIndex >= lineText.length) return null;
  const ch = lineText[targetCharIndex];

  const startMask = computeCodeMask(lineText);
  if (!startMask[targetCharIndex]) return null;

  if (OPEN_TO_CLOSE[ch]) {
    const openChar = ch;
    const closeChar = OPEN_TO_CLOSE[ch];
    let depth = 0;
    for (let r = rowIdx; r < lines.length; r += 1) {
      const txt = lines[r].text;
      const mask = r === rowIdx ? startMask : computeCodeMask(txt);
      const startC = r === rowIdx ? targetCharIndex : 0;
      for (let c = startC; c < txt.length; c += 1) {
        if (!mask[c]) continue;
        if (txt[c] === openChar) depth += 1;
        else if (txt[c] === closeChar) {
          depth -= 1;
          if (depth === 0) {
            return {
              open: { lineNumber: targetLineNumber, charIndex: targetCharIndex },
              close: { lineNumber: lines[r].lineNumber, charIndex: c },
            };
          }
        }
      }
    }
    return null;
  }

  if (CLOSE_TO_OPEN[ch]) {
    const closeChar = ch;
    const openChar = CLOSE_TO_OPEN[ch];
    let depth = 0;
    for (let r = rowIdx; r >= 0; r -= 1) {
      const txt = lines[r].text;
      const mask = r === rowIdx ? startMask : computeCodeMask(txt);
      const startC = r === rowIdx ? targetCharIndex : txt.length - 1;
      for (let c = startC; c >= 0; c -= 1) {
        if (!mask[c]) continue;
        if (txt[c] === closeChar) depth += 1;
        else if (txt[c] === openChar) {
          depth -= 1;
          if (depth === 0) {
            return {
              open: { lineNumber: lines[r].lineNumber, charIndex: c },
              close: { lineNumber: targetLineNumber, charIndex: targetCharIndex },
            };
          }
        }
      }
    }
    return null;
  }

  return null;
}
