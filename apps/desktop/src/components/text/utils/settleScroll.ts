/**
 * Jumps in a long document (`ov-md-long`, see index.css). Blocks of such a document are laid out
 * only when they come near the viewport, with estimated heights before that. A jump therefore
 * lands on an estimated position, and the blocks around the destination then take their real
 * heights and move it: in Chromium the target was 300 px away one frame after the jump. So a jump
 * is made instantly and corrected on the following frames until it holds.
 */

/** Frames over which a jump is corrected at most. */
const SETTLE_FRAMES = 6;
/** Frames always checked: the blocks near the destination are laid out on the first ones. */
const MIN_SETTLE_FRAMES = 2;

export type ScrollBlock = 'start' | 'center';

function requestFrame(callback: () => void): number {
  return typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame(callback)
    : window.setTimeout(callback, 16);
}

function cancelFrame(handle: number): void {
  if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(handle);
  else window.clearTimeout(handle);
}

/**
 * Scroll offset of `scroller` that brings `el` to its start (minus the element's scroll margin,
 * as `scrollIntoView` does) or its middle.
 */
export function scrollTopFor(el: Element, scroller: HTMLElement, block: ScrollBlock): number {
  const rect = el.getBoundingClientRect();
  const top = rect.top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  if (block === 'center') return top - (scroller.clientHeight - rect.height) / 2;
  const margin = Number.parseFloat(getComputedStyle(el).scrollMarginBlockStart);
  return top - (Number.isFinite(margin) ? margin : 0);
}

/**
 * Scrolls `scroller` to `targetTop()` now, then again on each following frame while that still
 * moves it (at least MIN_SETTLE_FRAMES, at most SETTLE_FRAMES). `targetTop` returning `null`
 * (the target is gone) stops. Returns a function that cancels the remaining corrections.
 */
export function scrollAndSettle(scroller: HTMLElement, targetTop: () => number | null): () => void {
  let frame = 0;
  let checked = 0;
  /** Scrolls to the target; whether the position changed. */
  const apply = (): boolean | null => {
    const top = targetTop();
    if (top === null) return null;
    const before = scroller.scrollTop;
    // The browser clamps to the scroll range.
    scroller.scrollTop = Math.max(0, top);
    return Math.abs(scroller.scrollTop - before) > 1;
  };
  const step = () => {
    frame = 0;
    checked += 1;
    const moved = apply();
    if (moved === null) return;
    if ((moved || checked < MIN_SETTLE_FRAMES) && checked < SETTLE_FRAMES) frame = requestFrame(step);
  };
  if (apply() !== null) frame = requestFrame(step);
  return () => {
    if (frame) cancelFrame(frame);
    frame = 0;
  };
}
