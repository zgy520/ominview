import type { PdfRenderCrop, PdfRenderPriority } from '../types/pdf';
import { safeDecodeURIComponent } from '../utils/resourceUri';
import { isWindowsWebViewOrigin } from './transport';

const ASSET_SESSION_NONCE = Date.now().toString(36);

export function buildImageAssetUrl(docId: number, assetPath: string): string {
  const normalized = assetPath.replace(/^\/+/, '');
  if (isWindowsWebViewOrigin()) {
    return `http://omniview-asset.localhost/image/${docId}/${normalized}`;
  }
  return `omniview-asset://localhost/image/${docId}/${normalized}`;
}

export interface PdfPageAssetOptions {
  rotation?: number;
  crop?: PdfRenderCrop | null;
  priority?: PdfRenderPriority;
}

export function buildPdfPageAssetUrl(
  docId: number,
  pageIndex: number,
  scale: number,
  requestId = 0,
  options?: PdfPageAssetOptions,
): string {
  const params: string[] = [`scale=${scale.toFixed(2)}`];
  const rot = options?.rotation ? ((options.rotation % 360) + 360) % 360 : 0;
  if (rot !== 0) {
    params.push(`rot=${rot}`);
  }
  if (options?.crop) {
    const c = options.crop;
    params.push(
      `cx=${c.x.toFixed(4)}`,
      `cy=${c.y.toFixed(4)}`,
      `cw=${c.w.toFixed(4)}`,
      `ch=${c.h.toFixed(4)}`,
    );
  }
  if (options?.priority && options.priority !== 'high') {
    params.push(`pri=${options.priority}`);
  }
  if (requestId > 0) {
    params.push(`req=${requestId}`);
  }
  params.push(`s=${ASSET_SESSION_NONCE}`);
  const q = params.join('&');
  if (isWindowsWebViewOrigin()) {
    return `http://omniview-asset.localhost/pdf/${docId}/page/${pageIndex}?${q}`;
  }
  return `omniview-asset://localhost/pdf/${docId}/page/${pageIndex}?${q}`;
}

export function buildOfficeMediaAssetUrl(docId: number, mediaId: string): string {
  const safeId = encodeURIComponent(mediaId);
  if (isWindowsWebViewOrigin()) {
    return `http://omniview-asset.localhost/office/${docId}/media/${safeId}`;
  }
  return `omniview-asset://localhost/office/${docId}/media/${safeId}`;
}

/**
 * Rendered Markdown HTML of a text document, served as raw bytes by the engine (never JSON IPC).
 * A non-zero `requestId` registers the render as cancellable through `requestCancel`.
 */
export function buildMarkdownHtmlUrl(docId: number, requestId = 0): string {
  const query = requestId > 0 ? `?req=${requestId}` : '';
  if (isWindowsWebViewOrigin()) {
    return `http://omniview-asset.localhost/text/${docId}/md-html${query}`;
  }
  return `omniview-asset://localhost/text/${docId}/md-html${query}`;
}

export function buildMarkdownLocalImageUrl(docId: number, relPath: string): string {
  const clean = relPath
    .replace(/^omniview-md-rel:\/\//i, '')
    .replace(/^\/+/, '');
  // Re-encode each segment; malformed escapes such as `100%.png` are kept literally (as `%25`).
  const encodedPath = clean
    .split('/')
    .map((seg) => encodeURIComponent(safeDecodeURIComponent(seg)))
    .join('/');
  if (isWindowsWebViewOrigin()) {
    return `http://omniview-asset.localhost/md-img/${docId}/${encodedPath}`;
  }
  return `omniview-asset://localhost/md-img/${docId}/${encodedPath}`;
}

export function rewriteEpubResourceUrls(html: string, docId: number): string {
  const targetPrefix = isWindowsWebViewOrigin()
    ? `http://omniview-epub.localhost/${docId}/`
    : `omniview-epub://localhost/${docId}/`;
  return html.replaceAll('omniview-epub://res/', targetPrefix);
}
