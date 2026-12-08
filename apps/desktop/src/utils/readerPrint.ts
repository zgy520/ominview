/**
 * Triggers a clean article print for Markdown or EPUB readers.
 * Sets `data-ov-print="<kind>"` on `<html>` so `@media print` rules in `index.css`
 * hide application chrome and un-clip scroll/paginated containers around `[data-ov-print-root]`.
 */
export function printReaderArticle(kind: 'markdown' | 'epub', win: Window = window): void {
  const root = win.document.documentElement;
  const cleanup = () => {
    delete root.dataset.ovPrint;
    win.removeEventListener('afterprint', cleanup);
  };
  root.dataset.ovPrint = kind;
  win.addEventListener('afterprint', cleanup);
  try {
    win.print();
  } finally {
    // Some WebView / jsdom environments do not dispatch `afterprint` synchronously or at all.
    win.setTimeout(cleanup, 0);
  }
}
