import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { engineClient, epubResourceCspSource } from '../../services/engineClient';
import { useAppStore } from '../../store/appStore';
import {
  bridgeEpubFrameEvents,
  EPUB_FRAME_SANDBOX,
  prepareEpubFrameDocument,
  type EpubFrameVariant,
} from './epubFrameDocument';

interface EpubFrameProps {
  /** Book whose resources the frame may load. A frame keeps the book it was created with. */
  docId: number;
  /** Role of the frame (see `EpubFrameVariant`); fixed for the frame's lifetime. */
  variant: EpubFrameVariant;
  /** Accessible name of the frame. */
  title: string;
  className?: string;
  style?: CSSProperties;
  hidden?: boolean;
  testId?: string;
  /** Publisher stylesheet of the chapter shown in the frame (already scoped and rewritten). */
  publisherCss?: string;
  publisherCssTestId?: string;
  /** Called once the frame document is ready to receive content. */
  onDocument?: (doc: Document) => void;
  /** Content rendered into the frame's `<body>`. */
  children?: ReactNode;
}

/**
 * A sandboxed, script-less book frame (ADR-006). It writes the book document skeleton (policy,
 * theme palettes, reader stylesheet), keeps the theme in sync, bridges key and mouse-press events
 * to the app, and renders `children` into the frame with a React portal: React keeps owning that
 * DOM and delivers events from it to the handlers in the app's component tree.
 */
export function EpubFrame({
  docId,
  variant,
  title,
  className,
  style,
  hidden,
  testId,
  publisherCss,
  publisherCssTestId,
  onDocument,
  children,
}: EpubFrameProps) {
  const theme = useAppStore((s) => s.theme);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [frameDoc, setFrameDoc] = useState<Document | null>(null);
  const setupRef = useRef({ docId, variant, onDocument });
  setupRef.current = { docId, variant, onDocument };

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc) return undefined;
    const setup = setupRef.current;
    prepareEpubFrameDocument(doc, setup.variant, epubResourceCspSource(setup.docId));
    const unbridge = bridgeEpubFrameEvents(frame, doc, {
      onExternalLink: (href) => void engineClient.openExternalUrl(href),
    });
    setFrameDoc(doc);
    setup.onDocument?.(doc);
    return unbridge;
  }, []);

  useLayoutEffect(() => {
    frameDoc?.documentElement.setAttribute('data-theme', theme);
  }, [frameDoc, theme]);

  // The portals come before the frame element: when this component unmounts, React then removes
  // the portal content while the frame (and its document) still exist.
  return (
    <>
      {frameDoc ? createPortal(children, frameDoc.body) : null}
      {frameDoc && publisherCss
        ? createPortal(<style data-testid={publisherCssTestId}>{publisherCss}</style>, frameDoc.head)
        : null}
      <iframe
        ref={frameRef}
        title={title}
        sandbox={EPUB_FRAME_SANDBOX}
        hidden={hidden}
        data-testid={testId}
        className={className}
        style={style}
      />
    </>
  );
}
