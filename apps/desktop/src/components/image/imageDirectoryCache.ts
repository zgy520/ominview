import type { ImageSiblingItem } from '../../types/image';

const MAX_DIR_CACHE_ENTRIES = 16;
const MAX_THUMB_CACHE_ENTRIES = 160;

interface CachedDirEntry {
  items: ImageSiblingItem[];
  scrollLeft: number;
}

const dirCache = new Map<string, CachedDirEntry>();
const thumbUrlCache = new Map<string, string>();
const inFlightThumbs = new Map<string, Promise<string | null>>();

export function getParentDirKey(uri: string): string {
  const base = uri.split(/[?#]/)[0] ?? uri;
  const idx = base.lastIndexOf('/');
  return idx >= 0 ? base.slice(0, idx + 1) : base;
}

export function getCachedImageSiblings(docUri: string): {
  items: ImageSiblingItem[];
  scrollLeft: number;
} | null {
  const dirKey = getParentDirKey(docUri);
  const hit = dirCache.get(dirKey);
  if (!hit || !hit.items.some((item) => item.uri === docUri)) {
    return null;
  }
  dirCache.delete(dirKey);
  dirCache.set(dirKey, hit);
  return { items: hit.items, scrollLeft: hit.scrollLeft };
}

export function setCachedImageSiblings(docUri: string, items: ImageSiblingItem[]): void {
  const dirKey = getParentDirKey(docUri);
  const prev = dirCache.get(dirKey);
  if (prev) {
    dirCache.delete(dirKey);
  } else if (dirCache.size >= MAX_DIR_CACHE_ENTRIES) {
    const oldest = dirCache.keys().next().value;
    if (oldest !== undefined) {
      dirCache.delete(oldest);
    }
  }
  dirCache.set(dirKey, {
    items,
    scrollLeft: prev?.scrollLeft ?? 0,
  });
}

export function setCachedFilmstripScroll(docUri: string, scrollLeft: number): void {
  const dirKey = getParentDirKey(docUri);
  const entry = dirCache.get(dirKey);
  if (entry) {
    entry.scrollLeft = Math.max(0, scrollLeft);
  }
}

export function getCachedThumbObjectUrl(itemUri: string): string | null {
  const hit = thumbUrlCache.get(itemUri);
  if (!hit) return null;
  thumbUrlCache.delete(itemUri);
  thumbUrlCache.set(itemUri, hit);
  return hit;
}

export function canUseThumbBlobCache(): boolean {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return false;
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return false;
  return true;
}

function storeThumbObjectUrl(itemUri: string, objectUrl: string): void {
  const prev = thumbUrlCache.get(itemUri);
  if (prev) {
    thumbUrlCache.delete(itemUri);
    if (prev !== objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(prev);
    }
  } else if (thumbUrlCache.size >= MAX_THUMB_CACHE_ENTRIES) {
    const oldestKey = thumbUrlCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestUrl = thumbUrlCache.get(oldestKey);
      thumbUrlCache.delete(oldestKey);
      if (oldestUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(oldestUrl);
      }
    }
  }
  thumbUrlCache.set(itemUri, objectUrl);
}

export function loadCachedThumbObjectUrl(
  itemUri: string,
  fetchUrl: string,
): Promise<string | null> {
  const existing = getCachedThumbObjectUrl(itemUri);
  if (existing) {
    return Promise.resolve(existing);
  }
  const pending = inFlightThumbs.get(itemUri);
  if (pending) {
    return pending;
  }
  const task = fetch(fetchUrl)
    .then(async (resp) => {
      if (!resp.ok) return null;
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      storeThumbObjectUrl(itemUri, objUrl);
      return objUrl;
    })
    .catch(() => null)
    .finally(() => {
      inFlightThumbs.delete(itemUri);
    });
  inFlightThumbs.set(itemUri, task);
  return task;
}

export function clearImageDirectoryCache(): void {
  dirCache.clear();
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    for (const url of thumbUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
  }
  thumbUrlCache.clear();
  inFlightThumbs.clear();
}
