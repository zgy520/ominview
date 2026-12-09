import { safeDecodeURIComponent } from '../../../utils/resourceUri';
import { BLOCKED_MARKDOWN_HREF } from './markdownAnchors';

/** What a link inside the rendered Markdown points at. */
export type MarkdownLinkTarget =
  /** A spot in this document (`#heading`, footnotes, or a link back to this same file). */
  | { kind: 'fragment'; href: string }
  /** Opened in the system browser / mail client by the app shell. */
  | { kind: 'external'; url: string }
  /** A local file, opened in a tab; `fragment` is jumped to once it is rendered. */
  | { kind: 'document'; uri: string; fragment: string | null }
  /** A local folder (the link ends with `/`), shown in the file manager. */
  | { kind: 'directory'; uri: string }
  /** Blocked by the renderer, root-relative (`/x`), another scheme, or not resolvable. */
  | { kind: 'unsupported' };

const EXTERNAL_SCHEME = /^(https?:|mailto:)/i;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Resolves `href` (as written in the Markdown) against the document's `file://` URI. Relative
 * paths may climb out of the document folder: links are followed only on a user click and open
 * read-only, exactly like opening the file by hand. The URI is still validated by the engine.
 */
export function classifyMarkdownLink(href: string, docUri: string): MarkdownLinkTarget {
  const raw = href.trim();
  if (!raw || raw === BLOCKED_MARKDOWN_HREF) return { kind: 'unsupported' };
  if (raw.startsWith('#')) return { kind: 'fragment', href: raw };
  if (EXTERNAL_SCHEME.test(raw)) return { kind: 'external', url: raw };
  // Root-relative links depend on a site root (e.g. a repository), which is unknown here.
  if (raw.startsWith('/') || raw.startsWith('\\') || ANY_SCHEME.test(raw)) {
    return { kind: 'unsupported' };
  }
  if (!docUri.toLowerCase().startsWith('file:')) return { kind: 'unsupported' };

  let url: URL;
  try {
    url = new URL(raw, docUri);
  } catch {
    return { kind: 'unsupported' };
  }
  if (url.protocol !== 'file:') return { kind: 'unsupported' };
  const fragment = url.hash.length > 1 ? safeDecodeURIComponent(url.hash.slice(1)) : null;
  url.hash = '';
  url.search = '';
  const uri = url.href;

  const base = new URL(docUri);
  base.hash = '';
  base.search = '';
  if (uri === base.href) {
    return { kind: 'fragment', href: fragment ? `#${encodeURIComponent(fragment)}` : '#' };
  }
  if (url.pathname.endsWith('/')) return { kind: 'directory', uri };
  return { kind: 'document', uri, fragment };
}

/** Link target as shown to the user (status bar): as written, with escapes decoded. */
export function displayMarkdownLink(href: string): string {
  return safeDecodeURIComponent(href.trim());
}

/** Address copied by "Copy link address": absolute for local targets, as written otherwise. */
export function markdownLinkAddress(href: string, docUri: string): string | null {
  const target = classifyMarkdownLink(href, docUri);
  switch (target.kind) {
    case 'external':
      return target.url;
    case 'document':
      return target.fragment ? `${target.uri}#${encodeURIComponent(target.fragment)}` : target.uri;
    case 'directory':
      return target.uri;
    case 'fragment':
      return target.href.length > 1 ? `${docUri.split('#')[0]}${target.href}` : null;
    default:
      return null;
  }
}
