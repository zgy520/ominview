/**
 * Viewer modules the app loads lazily (see `viewers/registry.tsx`).
 *
 * The first `import()` of a viewer transforms its whole module graph. On a busy machine that
 * alone can take longer than a `findBy*` wait (5 s), so a test that opens a viewer through the
 * app would fail before the viewer even exists. Loading the modules in `beforeAll` (with
 * `PRELOAD_TIMEOUT_MS`) moves that one-off cost out of the assertions; the lazy imports then
 * resolve from the module cache.
 */
const VIEWER_MODULES = {
  text: () => import('../../components/TextViewer'),
  image: () => import('../../components/ImageViewer'),
  epub: () => import('../../components/EpubViewer'),
  pdf: () => import('../../components/PdfViewer'),
  office: () => import('../../components/OfficeViewer'),
} as const;

export type PreloadableViewer = keyof typeof VIEWER_MODULES;

/** Generous: the transform is a one-off per test file, and this only bounds a hang. */
export const PRELOAD_TIMEOUT_MS = 120_000;

export async function preloadViewers(...kinds: PreloadableViewer[]): Promise<void> {
  await Promise.all(kinds.map((kind) => VIEWER_MODULES[kind]()));
}
