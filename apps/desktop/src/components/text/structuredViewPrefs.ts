import { useSyncExternalStore } from 'react';
import { engineClient } from '../../services/engineClient';
import { DEFAULT_INLINE_LIMIT, isInlineLimit, type InlineLimit } from './utils/jsonValueFormat';

/**
 * Device-local UI preferences shared by the structured value views (JSON trees, JSON / CSV
 * tables). Persisted as one object under a single key via the generic `prefs_get` / `prefs_set`
 * commands; unknown fields are preserved so later additions do not clobber each other.
 */
export const STRUCTURED_VIEW_PREFS_KEY = 'structured_view_prefs';

type Listener = () => void;

let inlineLimit: InlineLimit = DEFAULT_INLINE_LIMIT;
let storedRecord: Record<string, unknown> = {};
let hydration: Promise<void> | null = null;
/** Set once the user (or a test) picks a value, so a late hydration cannot override it. */
let locallyChosen = false;
const listeners = new Set<Listener>();

function notify() {
  for (const listener of listeners) listener();
}

function hydrate(): Promise<void> {
  if (!hydration) {
    hydration = engineClient
      .prefsGet<unknown>(STRUCTURED_VIEW_PREFS_KEY)
      .then((raw) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
        const record = raw as Record<string, unknown>;
        storedRecord = { ...record, ...(locallyChosen ? { inlineLimit } : {}) };
        if (!locallyChosen && isInlineLimit(record.inlineLimit) && record.inlineLimit !== inlineLimit) {
          inlineLimit = record.inlineLimit;
          notify();
        }
      })
      .catch(() => {
        // Preferences are best-effort: keep the default when storage is unavailable.
      });
  }
  return hydration;
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  void hydrate();
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): InlineLimit {
  return inlineLimit;
}

export function getInlineLimit(): InlineLimit {
  return inlineLimit;
}

export function setInlineLimit(next: InlineLimit): void {
  if (!isInlineLimit(next)) return;
  locallyChosen = true;
  if (next !== inlineLimit) {
    inlineLimit = next;
    notify();
  }
  // Merge into whatever is stored so sibling fields of this record survive.
  void hydrate().then(() => {
    storedRecord = { ...storedRecord, inlineLimit };
    return engineClient.prefsSet(STRUCTURED_VIEW_PREFS_KEY, storedRecord).catch(() => {});
  });
}

/** Chosen inline character limit; every mounted view re-renders when it changes. */
export function useInlineLimit(): InlineLimit {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Test hook: forget the in-memory value and the hydration state. */
export function resetStructuredViewPrefsForTests(): void {
  inlineLimit = DEFAULT_INLINE_LIMIT;
  storedRecord = {};
  hydration = null;
  locallyChosen = false;
  notify();
}
