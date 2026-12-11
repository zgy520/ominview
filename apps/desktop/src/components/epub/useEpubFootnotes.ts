import { useCallback, useEffect, useRef, useState } from 'react';
import { isElementNode } from './epubDom';
import type { EpubFootnoteData } from './EpubFootnotePopover';
import { originalTargetOf } from './epubFrameDocument';

/** Grace period for moving the pointer from a reference onto its hover pop-up. */
const FOOTNOTE_HOVER_CLOSE_MS = 280;
/** Scroll events this soon after a pop-up opens come from bringing its reference into view. */
export const FOOTNOTE_SCROLL_GRACE_MS = 400;

/** Footnote / cross-reference pop-up: what is open, how it closes, and hover timing. */
export function useEpubFootnotes() {
  const [footnote, setFootnote] = useState<EpubFootnoteData | null>(null);
  const xrefHoverTimerRef = useRef<number | null>(null);
  const footnoteHoverCloseTimerRef = useRef<number | null>(null);
  const footnoteReturnFocusRef = useRef<HTMLElement | null>(null);
  const footnoteOpenedAtRef = useRef<number>(0);
  const hoveredReferenceRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return () => {
      if (xrefHoverTimerRef.current !== null) {
        window.clearTimeout(xrefHoverTimerRef.current);
        xrefHoverTimerRef.current = null;
      }
      if (footnoteHoverCloseTimerRef.current !== null) {
        window.clearTimeout(footnoteHoverCloseTimerRef.current);
        footnoteHoverCloseTimerRef.current = null;
      }
    };
  }, []);

  const cancelFootnoteHoverClose = useCallback(() => {
    if (footnoteHoverCloseTimerRef.current !== null) {
      window.clearTimeout(footnoteHoverCloseTimerRef.current);
      footnoteHoverCloseTimerRef.current = null;
    }
  }, []);

  const openFootnote = useCallback(
    (data: EpubFootnoteData, reference: HTMLElement | null) => {
      cancelFootnoteHoverClose();
      footnoteReturnFocusRef.current = data.trigger === 'click' ? reference : null;
      footnoteOpenedAtRef.current = Date.now();
      setFootnote(data);
    },
    [cancelFootnoteHoverClose],
  );

  /** Closes the note pop-up; `restoreFocus` hands focus back to the reference that opened it. */
  const closeFootnote = useCallback(
    (restoreFocus = false) => {
      cancelFootnoteHoverClose();
      const reference = footnoteReturnFocusRef.current;
      footnoteReturnFocusRef.current = null;
      setFootnote(null);
      if (restoreFocus && reference?.isConnected) {
        reference.focus({ preventScroll: true });
      }
    },
    [cancelFootnoteHoverClose],
  );

  const scheduleFootnoteHoverClose = useCallback(() => {
    cancelFootnoteHoverClose();
    footnoteHoverCloseTimerRef.current = window.setTimeout(() => {
      footnoteHoverCloseTimerRef.current = null;
      setFootnote((cur) => (cur?.trigger === 'hover' ? null : cur));
    }, FOOTNOTE_HOVER_CLOSE_MS);
  }, [cancelFootnoteHoverClose]);

  // Clicked and search pop-ups close when the reader clicks elsewhere. Presses inside a book frame
  // arrive re-dispatched on the frame; judge them by the element pressed inside it.
  useEffect(() => {
    if (!footnote || footnote.trigger === 'hover') return;
    const onPointerDown = (e: globalThis.MouseEvent) => {
      const origin = originalTargetOf(e);
      const target = isElementNode(origin) ? origin : null;
      if (target?.closest('[data-ov-footnote-popover]')) return;
      if (isElementNode(e.target) && e.target.closest('[data-ov-footnote-popover]')) return;
      if (target && footnoteReturnFocusRef.current?.contains(target)) return;
      closeFootnote(false);
    };
    window.addEventListener('mousedown', onPointerDown, true);
    return () => window.removeEventListener('mousedown', onPointerDown, true);
  }, [footnote, closeFootnote]);

  return {
    footnote,
    setFootnote,
    xrefHoverTimerRef,
    footnoteOpenedAtRef,
    hoveredReferenceRef,
    cancelFootnoteHoverClose,
    openFootnote,
    closeFootnote,
    scheduleFootnoteHoverClose,
  };
}

export type EpubFootnotesApi = ReturnType<typeof useEpubFootnotes>;
