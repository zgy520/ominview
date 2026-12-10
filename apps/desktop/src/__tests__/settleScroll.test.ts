import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scrollAndSettle, scrollTopFor } from '../components/text/utils/settleScroll';

/** Frames run only when the test says so. */
function installFrames() {
  let queue: Array<() => void> = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    queue.push(() => cb(performance.now()));
    return queue.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    queue = [];
  });
  return {
    pending: () => queue.length,
    run: () => {
      const due = queue;
      queue = [];
      for (const cb of due) cb();
    },
  };
}

/** A scroller whose scroll range ends at `max`, like a browser clamping `scrollTop`. */
function fakeScroller(max = 10_000) {
  let top = 0;
  const writes: number[] = [];
  const el = {
    get scrollTop() {
      return top;
    },
    set scrollTop(value: number) {
      writes.push(value);
      top = Math.min(max, Math.max(0, value));
    },
  };
  return { el: el as unknown as HTMLElement, writes };
}

describe('jumps in long documents settle over the next frames', () => {
  let frames: ReturnType<typeof installFrames>;

  beforeEach(() => {
    frames = installFrames();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('jumps at once and corrects while the destination still moves, then stops', () => {
    const { el } = fakeScroller();
    // Blocks around the destination take their real height on the first frame: it moves.
    const positions = [5000, 5297, 5297, 5297];
    let call = 0;
    scrollAndSettle(el, () => positions[Math.min(call++, positions.length - 1)]);
    expect(el.scrollTop).toBe(5000);
    frames.run();
    expect(el.scrollTop).toBe(5297);
    frames.run();
    expect(el.scrollTop).toBe(5297);
    // Two frames without movement after a correction: done.
    expect(frames.pending()).toBe(0);
  });

  it('checks a minimum number of frames even when nothing moves at first', () => {
    const { el } = fakeScroller();
    const positions = [800, 800, 950];
    let call = 0;
    scrollAndSettle(el, () => positions[Math.min(call++, positions.length - 1)]);
    frames.run();
    expect(frames.pending()).toBe(1);
    frames.run();
    expect(el.scrollTop).toBe(950);
  });

  it('gives up after a bounded number of frames, at the end of the scroll range, or when the target is gone', () => {
    const { el } = fakeScroller();
    let top = 0;
    scrollAndSettle(el, () => (top += 100));
    for (let i = 0; i < 10; i++) frames.run();
    expect(frames.pending()).toBe(0);
    expect(el.scrollTop).toBe(700);

    const end = fakeScroller(1200);
    scrollAndSettle(end.el, () => 5000);
    frames.run();
    frames.run();
    expect(end.el.scrollTop).toBe(1200);
    expect(frames.pending()).toBe(0);

    const gone = fakeScroller();
    scrollAndSettle(gone.el, () => null);
    expect(gone.writes).toEqual([]);
    expect(frames.pending()).toBe(0);
  });

  it('can be cancelled, e.g. by the next jump', () => {
    const { el } = fakeScroller();
    let top = 1000;
    const stop = scrollAndSettle(el, () => (top += 50));
    stop();
    frames.run();
    expect(el.scrollTop).toBe(1050);
  });

  it('measures the offset bringing an element to the start (minus its scroll margin) or the middle', () => {
    const scroller = document.createElement('div');
    const el = document.createElement('h2');
    el.style.scrollMarginBlockStart = '20px';
    scroller.appendChild(el);
    document.body.appendChild(scroller);
    Object.defineProperty(scroller, 'clientHeight', { value: 600 });
    scroller.scrollTop = 0;
    scroller.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    el.getBoundingClientRect = () => ({ top: 900, height: 40 }) as DOMRect;
    expect(scrollTopFor(el, scroller, 'start')).toBe(780);
    expect(scrollTopFor(el, scroller, 'center')).toBe(800 - 280);
    scroller.remove();
  });
});
