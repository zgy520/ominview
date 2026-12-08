import { printReaderArticle } from '../../../utils/readerPrint';

/**
 * Triggers a clean Markdown article print via the shared reader print helper.
 */
export function printMarkdownArticle(win: Window = window): void {
  printReaderArticle('markdown', win);
}
