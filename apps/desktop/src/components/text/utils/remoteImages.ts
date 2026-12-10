/**
 * Remote images in rendered Markdown. The Rust renderer never writes a `src` for them: the URL
 * travels in {@link REMOTE_IMAGE_ATTR} and is only loaded after the reader opts in for the
 * document. The choice lasts for this opening of the document (document ids are never reused
 * within a session) and is never persisted.
 */

/** Attribute carrying a remote image URL in place of `src`. */
export const REMOTE_IMAGE_ATTR = 'data-md-remote-src';
/** Loading state written on remote images; only `loaded` ones are visible. */
export const REMOTE_IMAGE_STATE_ATTR = 'data-md-remote-state';
/** Class of the placeholder shown instead of a remote image. */
export const REMOTE_IMAGE_PLACEHOLDER_CLASS = 'ov-md-remote-img';

export type RemoteImageState = 'blocked' | 'loading' | 'loaded' | 'failed' | 'insecure';

const consentedDocs = new Set<number>();

export function hasRemoteImageConsent(docId: number): boolean {
  return consentedDocs.has(docId);
}

export function grantRemoteImageConsent(docId: number): void {
  consentedDocs.add(docId);
}

/**
 * Reloading a tab reopens the same file under a new document id; it is still the same opening,
 * so the choice moves along.
 */
export function transferRemoteImageConsent(fromDocId: number, toDocId: number): void {
  if (!consentedDocs.delete(fromDocId)) return;
  consentedDocs.add(toDocId);
}

/** Test helper: forgets every consent. */
export function resetRemoteImageConsent(): void {
  consentedDocs.clear();
}

/** Only `https:` images can be loaded; the content security policy allows no other remote origin. */
export function isLoadableRemoteImage(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Host shown for a remote image without alt text (the raw value if it is not a URL). */
export function remoteImageHost(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}
