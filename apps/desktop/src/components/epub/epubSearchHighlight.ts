const BLOCK_BREAK_TAGS = new Set([
  'P',
  'BR',
  'DIV',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'TR',
  'TD',
  'TH',
  'BLOCKQUOTE',
  'PRE',
]);

interface CharMapEntry {
  node: Text;
  start: number;
  end: number;
}

interface NodeSliceMark {
  start: number;
  end: number;
  occIndex: number;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function unwrapEpubSearchMarks(root: HTMLElement): void {
  const doc = root.ownerDocument;
  for (const mark of Array.from(root.querySelectorAll('mark.ov-epub-hit'))) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(doc.createTextNode(mark.textContent ?? ''), mark);
    parent.normalize();
  }
}

function collectBlockFlatText(blockRoot: HTMLElement, isScopedBlock: boolean) {
  let flat = '';
  const map: Array<CharMapEntry | null> = [];

  const pushSpace = (entry: CharMapEntry | null) => {
    if (flat.length === 0 || flat.endsWith(' ')) return;
    flat += ' ';
    map.push(entry);
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      const val = textNode.nodeValue ?? '';
      let i = 0;
      while (i < val.length) {
        const cp = val.codePointAt(i);
        const step = cp !== undefined && cp > 0xffff ? 2 : 1;
        const ch = val.slice(i, i + step);
        if (/\s/.test(ch)) {
          pushSpace({ node: textNode, start: i, end: i + step });
        } else {
          flat += ch;
          map.push({ node: textNode, start: i, end: i + step });
        }
        i += step;
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toUpperCase();
    if (tag === 'BUTTON' || tag === 'RT' || tag === 'RP' || tag === 'SCRIPT' || tag === 'STYLE') {
      return;
    }
    if (isScopedBlock && el !== blockRoot && el.hasAttribute('data-ov-block')) {
      return;
    }
    const isBreak = el !== blockRoot && BLOCK_BREAK_TAGS.has(tag);
    if (isBreak) {
      pushSpace(null);
    }
    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
    if (isBreak) {
      pushSpace(null);
    }
  };

  walk(blockRoot);
  return { flat, map };
}

function isWordChar(ch: string): boolean {
  return /[\p{L}\p{N}_]/u.test(ch);
}

function passesWordBoundary(text: string, query: string, start: number, end: number): boolean {
  const firstChar = Array.from(query)[0];
  const lastChars = Array.from(query);
  const lastChar = lastChars[lastChars.length - 1];
  if (firstChar && isWordChar(firstChar) && start > 0) {
    const prev = Array.from(text.slice(0, start)).pop();
    if (prev && isWordChar(prev)) return false;
  }
  if (lastChar && isWordChar(lastChar) && end < text.length) {
    const next = Array.from(text.slice(end))[0];
    if (next && isWordChar(next)) return false;
  }
  return true;
}

/**
 * Highlights all matches of `query` across inline elements (such as `<code>`, `<b>`, `<em>`)
 * within each `[data-ov-block]` container while skipping `<rt>/<rp>` ruby annotations and buttons.
 */
export function applyEpubSearchMarks(
  root: HTMLElement,
  query: string,
  caseSensitive: boolean,
  wholeWord = false,
  useRegex = false,
): HTMLElement[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  let re: RegExp;
  try {
    re = new RegExp(useRegex ? trimmed : escapeRegExp(trimmed), caseSensitive ? 'g' : 'gi');
  } catch {
    return [];
  }

  const blockEls = Array.from(root.querySelectorAll<HTMLElement>('[data-ov-block]'));
  // Marks are created by the chapter's own document (its book frame).
  const doc = root.ownerDocument;
  const targets =
    blockEls.length > 0
      ? blockEls.map((el) => ({ el, isScopedBlock: true }))
      : [{ el: root, isScopedBlock: false }];

  const allMarks: HTMLElement[] = [];
  const maxMarks = 500;

  for (const { el: blockEl, isScopedBlock } of targets) {
    if (allMarks.length >= maxMarks) break;
    const { flat, map } = collectBlockFlatText(blockEl, isScopedBlock);
    if (!flat) continue;

    re.lastIndex = 0;
    const perNode = new Map<Text, NodeSliceMark[]>();
    let occIndex = 0;
    let m: RegExpExecArray | null;

    while ((m = re.exec(flat)) !== null && occIndex < maxMarks) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      const start = m.index;
      const end = start + m[0].length;
      if (wholeWord && !passesWordBoundary(flat, m[0], start, end)) {
        continue;
      }
      let activeNode: Text | null = null;
      let segStart = 0;
      let segEnd = 0;

      const flushSegment = () => {
        if (!activeNode) return;
        const list = perNode.get(activeNode) ?? [];
        list.push({ start: segStart, end: segEnd, occIndex });
        perNode.set(activeNode, list);
        activeNode = null;
      };

      for (let pos = start; pos < end; pos++) {
        const entry = map[pos];
        if (!entry) continue;
        if (activeNode === entry.node && entry.start <= segEnd) {
          segEnd = Math.max(segEnd, entry.end);
        } else {
          flushSegment();
          activeNode = entry.node;
          segStart = entry.start;
          segEnd = entry.end;
        }
      }
      flushSegment();
      occIndex += 1;
    }

    for (const [textNode, slices] of perNode.entries()) {
      if (allMarks.length >= maxMarks) break;
      const raw = textNode.nodeValue ?? '';
      if (!textNode.parentNode || slices.length === 0) continue;
      slices.sort((a, b) => a.start - b.start);

      const frag = doc.createDocumentFragment();
      let cursor = 0;
      for (const slice of slices) {
        if (allMarks.length >= maxMarks) break;
        const s = Math.max(cursor, slice.start);
        const e = Math.min(raw.length, slice.end);
        if (e <= s) continue;
        if (s > cursor) {
          frag.appendChild(doc.createTextNode(raw.slice(cursor, s)));
        }
        const mark = doc.createElement('mark');
        mark.className = 'ov-epub-hit';
        mark.setAttribute('data-testid', 'epub-search-hit');
        mark.setAttribute('data-ov-hit-occ', String(slice.occIndex));
        mark.textContent = raw.slice(s, e);
        frag.appendChild(mark);
        allMarks.push(mark);
        cursor = e;
      }
      if (cursor < raw.length) {
        frag.appendChild(doc.createTextNode(raw.slice(cursor)));
      }
      textNode.parentNode.replaceChild(frag, textNode);
    }
  }

  return allMarks;
}
