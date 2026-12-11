import type { EpubChapterRoot, EpubRootElement } from '../../types/epub';

const ROOT_ATTRIBUTES = ['class', 'lang', 'dir', 'style'] as const;

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function rootAttributes(el: EpubRootElement | null | undefined): string {
  if (!el) return '';
  let out = '';
  for (const name of ROOT_ATTRIBUTES) {
    const value = el[name];
    if (typeof value === 'string' && value.trim()) {
      out += ` ${name}="${escapeAttribute(value)}"`;
    }
  }
  return out;
}

/**
 * Wraps sanitized chapter body HTML in `<ov-html>` / `<ov-body>`, which stand in for the
 * chapter's own `<html>` / `<body>`: the core maps publisher `html` / `body` / `:root` selectors
 * onto them, so rules such as `body.p-text p` keep matching. `data-ov-root` lets `:root` keep its
 * specificity. The wrappers' geometry and writing direction are fixed by the reader layer in
 * index.css.
 */
export function wrapEpubChapterHtml(html: string, root?: EpubChapterRoot | null): string {
  return `<ov-html data-ov-root=""${rootAttributes(root?.html)}><ov-body${rootAttributes(
    root?.body,
  )}>${html}</ov-body></ov-html>`;
}
