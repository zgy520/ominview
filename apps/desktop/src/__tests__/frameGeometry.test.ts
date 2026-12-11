import { afterEach, describe, expect, it, vi } from 'vitest';
import { toTopClientPoint, toTopClientRect, topLevelHost } from '../utils/frameGeometry';

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** An iframe in `doc` whose box sits at (`left`, `top`), drawn at `scale` of its layout size. */
function placeFrame(doc: Document, left: number, top: number, width: number, scale = 1) {
  const frame = doc.createElement('iframe');
  doc.body.appendChild(frame);
  Object.defineProperty(frame, 'offsetWidth', { value: width, configurable: true });
  Object.defineProperty(frame, 'offsetHeight', { value: width, configurable: true });
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(
    rect(left, top, width * scale, width * scale),
  );
  const inner = frame.contentDocument!;
  return { frame, inner };
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('frame geometry', () => {
  it('leaves nodes of the app document untouched', () => {
    const el = document.createElement('p');
    document.body.appendChild(el);
    expect(topLevelHost(el)).toBe(el);
    expect(toTopClientPoint(el, 12, 34)).toEqual({ x: 12, y: 34 });
  });

  it('maps points through nested and scaled frames into the app viewport', () => {
    const outer = placeFrame(document, 100, 50, 400);
    const inner = placeFrame(outer.inner, 20, 10, 200, 2);
    const p = inner.inner.createElement('p');
    inner.inner.body.appendChild(p);

    // The host of content inside the frames is the outermost frame element.
    expect(topLevelHost(p)).toBe(outer.frame);
    expect(topLevelHost(inner.frame)).toBe(outer.frame);

    // Inner frame: (5, 7) drawn at scale 2 from (20, 10) -> (30, 24) in the outer frame, which
    // sits at (100, 50) in the app.
    expect(toTopClientPoint(p, 5, 7)).toEqual({ x: 130, y: 74 });

    vi.spyOn(p, 'getBoundingClientRect').mockReturnValue(rect(5, 7, 10, 4));
    expect(toTopClientRect(p)).toEqual({ left: 130, top: 74, right: 150, bottom: 82 });
  });
});
