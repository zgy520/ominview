import { safeDecodeURIComponent } from '../../../utils/resourceUri';

/** Link target the Rust renderer substitutes for unsafe URLs (e.g. `javascript:`). */
export const BLOCKED_MARKDOWN_HREF = '#blocked-unsafe-url';

/** Prefix GitHub adds to rendered ids; README links sometimes keep it. */
const GITHUB_ID_PREFIX = 'user-content-';

/** Prefix the Rust renderer gives ids and anchor names written in raw HTML by the author. */
const AUTHOR_ID_PREFIX = 'ov-md-user-';

/**
 * Resolves an in-document `#fragment` href to an element inside the rendered article.
 *
 * Lookup order: exact element id (heading `ov-md-h-N`, footnote `ov-md-fn-N`, equation
 * `ov-md-math-<label>`), then the
 * GitHub-compatible heading slug (`data-md-slug`), then an author anchor from raw HTML
 * (`id` / `<a name>`, namespaced as `ov-md-user-*`), each with and without the `user-content-`
 * prefix, and finally a case-insensitive slug match. Never looks outside `article`, so ids of the
 * surrounding application can not be reached through document links.
 */
export function resolveMarkdownAnchor(article: HTMLElement, href: string): HTMLElement | null {
  if (!href.startsWith('#') || href === BLOCKED_MARKDOWN_HREF) return null;
  const raw = href.slice(1).trim();
  const decoded = safeDecodeURIComponent(raw).trim();
  if (!decoded) return null;

  const candidates = [decoded];
  // Equation ids keep their label percent-encoded (`\label{a b}` → `ov-md-math-a%20b`), exactly
  // as written in the links to them.
  if (raw !== decoded) candidates.push(raw);
  if (decoded.toLowerCase().startsWith(GITHUB_ID_PREFIX)) {
    candidates.push(decoded.slice(GITHUB_ID_PREFIX.length));
  }

  const withId = Array.from(article.querySelectorAll<HTMLElement>('[id]'));
  const withSlug = Array.from(article.querySelectorAll<HTMLElement>('[data-md-slug]'));
  const withName = Array.from(article.querySelectorAll<HTMLElement>('a[name]'));

  for (const candidate of candidates) {
    const byId = withId.find((el) => el.id === candidate);
    if (byId) return byId;
    const bySlug = withSlug.find((el) => el.dataset.mdSlug === candidate);
    if (bySlug) return bySlug;
    const authorId = AUTHOR_ID_PREFIX + candidate;
    const byAuthor =
      withId.find((el) => el.id === authorId) ??
      withName.find((el) => el.getAttribute('name') === authorId);
    if (byAuthor) return byAuthor;
  }
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const bySlug = withSlug.find((el) => (el.dataset.mdSlug ?? '').toLowerCase() === lower);
    if (bySlug) return bySlug;
  }
  return null;
}
