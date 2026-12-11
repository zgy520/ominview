/**
 * Geometry across same-origin iframes.
 *
 * Content shown in an iframe (EPUB book frames, ADR-006) reports client coordinates relative to
 * its own viewport. These helpers map them to the viewport of the document running this code, so
 * pop-ups and menus drawn in the app can be placed next to content inside a frame. They follow
 * the chain of `frameElement`s, adding each frame's position and the scale of any CSS transform on
 * it; content of the app document itself is returned unchanged.
 */

export interface ClientPoint {
  x: number;
  y: number;
}

export interface ClientRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

function viewOf(node: Node): Window | null {
  const doc = node.nodeType === 9 ? (node as Document) : node.ownerDocument;
  return doc?.defaultView ?? null;
}

/** The element hosting `win` in its parent document, unless `win` is this document's window. */
function hostFrameOf(win: Window | null): HTMLElement | null {
  if (!win || win.document === document) return null;
  try {
    return (win.frameElement as HTMLElement | null) ?? null;
  } catch {
    return null;
  }
}

/**
 * The node of this document that contains `node`: the outermost frame element `node` is shown in,
 * or `node` itself when it already belongs to this document.
 */
export function topLevelHost(node: Node): Node {
  let current: Node = node;
  for (let frame = hostFrameOf(viewOf(current)); frame; frame = hostFrameOf(viewOf(current))) {
    current = frame;
  }
  return current;
}

/** Maps a client point of the document `node` belongs to into this document's viewport. */
export function toTopClientPoint(node: Node, x: number, y: number): ClientPoint {
  let px = x;
  let py = y;
  let frame = hostFrameOf(viewOf(node));
  while (frame) {
    const rect = frame.getBoundingClientRect();
    // A transformed frame (fixed-layout zoom) draws its content scaled; unscaled frames and
    // frames that have no box yet map 1:1.
    const scaleX = rect.width > 0 && frame.offsetWidth > 0 ? rect.width / frame.offsetWidth : 1;
    const scaleY = rect.height > 0 && frame.offsetHeight > 0 ? rect.height / frame.offsetHeight : 1;
    px = rect.left + (frame.clientLeft + px) * scaleX;
    py = rect.top + (frame.clientTop + py) * scaleY;
    frame = hostFrameOf(viewOf(frame));
  }
  return { x: px, y: py };
}

/** The bounding rectangle of `el` in this document's viewport. */
export function toTopClientRect(el: Element): ClientRect {
  const r = el.getBoundingClientRect();
  const start = toTopClientPoint(el, r.left, r.top);
  const end = toTopClientPoint(el, r.right, r.bottom);
  return { top: start.y, left: start.x, bottom: end.y, right: end.x };
}
