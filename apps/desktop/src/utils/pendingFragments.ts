/**
 * Fragments (`#heading`) to jump to once a document opened from a link is rendered. Keyed by
 * the tab's resource URI, because the viewer mounts before the opener learns anything else.
 */
const pendingFragments = new Map<string, string>();

export function setPendingFragment(uri: string, fragment: string): void {
  pendingFragments.set(uri, fragment);
}

/**
 * Reads the fragment waiting for `uri` without consuming it: an initialization that is
 * cancelled and restarted (React StrictMode, quick tab switches) must still find it.
 */
export function peekPendingFragment(uri: string): string | null {
  return pendingFragments.get(uri) ?? null;
}

/** Forgets the fragment for `uri` once a viewer has used it. */
export function clearPendingFragment(uri: string): void {
  pendingFragments.delete(uri);
}
