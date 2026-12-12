import { lazy, useCallback, type ComponentType, type LazyExoticComponent } from 'react';
import type { DocOpenResponse } from '../types/core';

/**
 * Props of a registered viewer. The host (ActiveViewerHost) passes the tab as it was when the
 * viewer mounted and stable callbacks: a viewer reads the tab's saved reading state
 * (`view_state`, `last_anchor`, `zoom_scale`) when it mounts or switches documents, never as an
 * update, and keeps its own position in state.
 */
export interface ViewerHostProps {
  tab: DocOpenResponse;
  /** Opens a resource in a tab; `fragment` is a spot to show once it is rendered. */
  onOpenUri?: (uri: string, options?: { fragment?: string | null }) => void;
  /** Shows a local folder in the system file manager. */
  onRevealUri?: (uri: string) => void;
  onReplaceTabUri?: (oldDocId: number, primaryUri: string, fallbackUris?: string[]) => void;
  /** Reloads the tab document from disk. */
  onReloadTab?: (docId: number) => void;
  /** Closes the tab document. */
  onCloseTab?: (docId: number) => void;
  /** Opens the resource with the OS default application. */
  onOpenWithDefaultApp?: (uri: string) => void;
}

export type RegisteredViewerComponent =
  | ComponentType<ViewerHostProps>
  | LazyExoticComponent<ComponentType<ViewerHostProps>>;

const TextViewerEntry = lazy(() =>
  import('../components/TextViewer').then((m) => ({ default: m.TextViewer })),
);

const ImageViewerEntry = lazy(() =>
  import('../components/ImageViewer').then((m) => ({
    default: function RegisteredImageViewer({
      tab,
      onReplaceTabUri,
      onReloadTab,
      onCloseTab,
      onOpenWithDefaultApp,
    }: ViewerHostProps) {
      const docId = tab.doc_id;
      // Stable: the image viewer re-installs its keyboard handling whenever this changes.
      const onNavigateUri = useCallback(
        (uri: string, fallbackUris?: string[]) => onReplaceTabUri?.(docId, uri, fallbackUris),
        [docId, onReplaceTabUri],
      );
      return (
        <m.ImageViewer
          tab={tab}
          onNavigateUri={onNavigateUri}
          onReloadTab={onReloadTab}
          onCloseTab={onCloseTab}
          onOpenWithDefaultApp={onOpenWithDefaultApp}
        />
      );
    },
  })),
);

const EpubViewerEntry = lazy(() =>
  import('../components/EpubViewer').then((m) => ({ default: m.EpubViewer })),
);

const PdfViewerEntry = lazy(() =>
  import('../components/PdfViewer').then((m) => ({ default: m.PdfViewer })),
);

const OfficeViewerEntry = lazy(() =>
  import('../components/OfficeViewer').then((m) => ({ default: m.OfficeViewer })),
);

const viewerRegistry = new Map<string, RegisteredViewerComponent>([
  ['text', TextViewerEntry],
  ['image', ImageViewerEntry],
  ['epub', EpubViewerEntry],
  ['pdf', PdfViewerEntry],
  ['office', OfficeViewerEntry],
]);

export function registerViewer(kind: string, component: RegisteredViewerComponent): void {
  viewerRegistry.set(kind, component);
}

export function getViewerComponent(kind: string): RegisteredViewerComponent | null {
  return viewerRegistry.get(kind) ?? null;
}

export function listRegisteredViewerKinds(): string[] {
  return Array.from(viewerRegistry.keys());
}
