import { useRef } from 'react';
import type { DocOpenResponse } from '../types/core';
import { useAppStore, type AppState } from './appStore';

/**
 * Subscribes to `selector(state)` and re-renders only when the result differs by `isEqual`:
 * while equal, the previous result is returned (same reference), so the component is skipped.
 * The same technique as Zustand's `useShallow`, with a custom comparison.
 */
export function useAppStoreEq<T>(
  selector: (state: AppState) => T,
  isEqual: (previous: T, next: T) => boolean,
): T {
  const previous = useRef<{ value: T } | null>(null);
  return useAppStore((state) => {
    const next = selector(state);
    if (previous.current && isEqual(previous.current.value, next)) return previous.current.value;
    previous.current = { value: next };
    return next;
  });
}

/**
 * Fields of a tab the shell shows (title bar, tab bar, status bar, palette) or uses to pick
 * the viewer. A viewer saving its reading position (`view_state`, `last_anchor`, `zoom_scale`)
 * or the background hash (`canonical_key`) change none of them.
 */
export function sameShellTab(a: DocOpenResponse, b: DocOpenResponse): boolean {
  return (
    a === b ||
    (a.doc_id === b.doc_id &&
      a.uri === b.uri &&
      a.viewer_kind === b.viewer_kind &&
      a.metadata === b.metadata &&
      a.open_ms === b.open_ms)
  );
}

/** Whether two tab lists look the same to the shell (see {@link sameShellTab}). */
export function sameShellTabs(
  a: readonly DocOpenResponse[],
  b: readonly DocOpenResponse[],
): boolean {
  return a === b || (a.length === b.length && a.every((tab, i) => sameShellTab(tab, b[i])));
}
