/**
 * Prints only the rendered Markdown article.
 *
 * Sets `data-ov-print="markdown"` on `<html>` so the `@media print` rules in `index.css` hide the
 * application chrome and un-clip the scroll containers around `[data-ov-print-root]`; the marker
 * is removed again on `afterprint`. Screen rendering never depends on the marker.
 */
export function printMarkdownArticle(win: Window = window): void {
  const root = win.document.documentElement;
  const cleanup = () => {
    delete root.dataset.ovPrint;
  };
  root.dataset.ovPrint = 'markdown';
  win.addEventListener('afterprint', cleanup, { once: true });
  try {
    win.print();
  } catch {
    win.removeEventListener('afterprint', cleanup);
    cleanup();
  }
}
