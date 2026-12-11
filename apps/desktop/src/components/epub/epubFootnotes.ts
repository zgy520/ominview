/**
 * Footnotes read in a pop-up. A note container is hidden from the text flow (see the reader
 * layer in index.css, which must stay in sync) when it is an `aside` marked as a footnote,
 * endnote or rearnote, or any element with `role="doc-footnote"`, and it carries an id the text
 * can link to. The deprecated generic `note` type is left visible: books also use it for callouts.
 */

const NOTE_ASIDE_TYPES = new Set(['footnote', 'endnote', 'rearnote']);
const NOTE_ASIDE_ROLES = new Set(['doc-footnote', 'doc-endnote']);

function hasLinkTarget(el: Element): boolean {
  return Boolean(el.id) || el.querySelector('[id]') !== null;
}

/** Whether `el` itself is a note container that pop-up mode hides from the flow. */
export function isPopupFootnoteContainer(el: Element): boolean {
  const role = el.getAttribute('role') ?? '';
  if (role === 'doc-footnote') return hasLinkTarget(el);
  if (el.tagName.toUpperCase() !== 'ASIDE') return false;
  const types = (el.getAttribute('epub:type') ?? '').split(/\s+/);
  const isNote = types.some((t) => NOTE_ASIDE_TYPES.has(t)) || NOTE_ASIDE_ROLES.has(role);
  return isNote && hasLinkTarget(el);
}

/** The hidden note container that holds `el`, if any. */
export function findPopupFootnoteContainer(el: Element | null | undefined): Element | null {
  let cur: Element | null = el ?? null;
  while (cur) {
    if (isPopupFootnoteContainer(cur)) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function fragmentOf(href: string): string | null {
  const hash = href.lastIndexOf('#');
  if (hash < 0 || hash === href.length - 1) return null;
  const frag = href.slice(hash + 1);
  // `#ov-epub-link:<path>` without a fragment points at a whole chapter.
  if (frag.startsWith('ov-epub-link:')) return null;
  try {
    return decodeURIComponent(frag);
  } catch {
    return frag;
  }
}

/** The first link in `article` (outside the note) that points at the note or an id inside it. */
export function findNoteReference(article: Element, note: Element): HTMLAnchorElement | null {
  const ids = new Set<string>();
  if (note.id) ids.add(note.id);
  for (const el of Array.from(note.querySelectorAll('[id]'))) {
    ids.add(el.id);
  }
  if (ids.size === 0) return null;
  for (const anchor of Array.from(article.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    if (note.contains(anchor)) continue;
    const frag = fragmentOf(anchor.getAttribute('href') ?? '');
    if (frag && ids.has(frag)) return anchor;
  }
  return null;
}
