import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { DocOpenResponse } from '../types/core';

export interface ViewerHostProps {
  tab: DocOpenResponse;
  /** Opens a resource in a tab; `fragment` is a spot to show once it is rendered. */
  onOpenUri?: (uri: string, options?: { fragment?: string | null }) => void;
  /** Shows a local folder in the system file manager. */
  onRevealUri?: (uri: string) => void;
  onReplaceTabUri?: (oldDocId: number, primaryUri: string, fallbackUris?: string[]) => void;
}

type RegisteredViewerComponent =
  | ComponentType<ViewerHostProps>
  | LazyExoticComponent<ComponentType<ViewerHostProps>>;

const TextViewerEntry = lazy(() =>
  import('../components/TextViewer').then((m) => ({ default: m.TextViewer })),
);

const ImageViewerEntry = lazy(() =>
  import('../components/ImageViewer').then((m) => ({
    default: function RegisteredImageViewer({ tab, onReplaceTabUri }: ViewerHostProps) {
      return (
        <m.ImageViewer
          tab={tab}
          onNavigateUri={(uri, fallbackUris) => onReplaceTabUri?.(tab.doc_id, uri, fallbackUris)}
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
