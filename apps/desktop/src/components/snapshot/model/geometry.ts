/**
 * Pixel geometry of the capture UI. Everything here is in stage pixels: physical pixels of the
 * frozen frame, origin at its top-left corner. Rectangles hold whole pixels, with `right` and
 * `bottom` exclusive, so a rectangle from pixel 10 to pixel 19 has `left: 10, right: 20`.
 */

export interface PxPoint {
  x: number;
  y: number;
}

export interface PxRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export const HANDLE_IDS: readonly HandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function rectWidth(rect: PxRect): number {
  return Math.max(0, rect.right - rect.left);
}

export function rectHeight(rect: PxRect): number {
  return Math.max(0, rect.bottom - rect.top);
}

export function isEmptyRect(rect: PxRect): boolean {
  return rect.right <= rect.left || rect.bottom <= rect.top;
}

export function rectsEqual(a: PxRect | null, b: PxRect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

export function containsPoint(rect: PxRect, point: PxPoint): boolean {
  return (
    point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom
  );
}

/** The common part of two rectangles; empty when they do not overlap. */
export function intersectRects(a: PxRect, b: PxRect): PxRect {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** The pixel of `bounds` nearest to `point`. */
export function clampPoint(point: PxPoint, bounds: PxRect): PxPoint {
  return {
    x: clamp(Math.round(point.x), bounds.left, bounds.right - 1),
    y: clamp(Math.round(point.y), bounds.top, bounds.bottom - 1),
  };
}

/**
 * The selection dragged from `start` to `current`. Both end pixels belong to it, so its size
 * is the distance plus one. With `square` the longer side wins and the square grows from
 * `start` in the drag direction, as far as `bounds` allows.
 */
export function rectFromDrag(
  start: PxPoint,
  current: PxPoint,
  bounds: PxRect,
  square = false,
): PxRect {
  const s = clampPoint(start, bounds);
  const c = clampPoint(current, bounds);
  if (!square) {
    return {
      left: Math.min(s.x, c.x),
      top: Math.min(s.y, c.y),
      right: Math.max(s.x, c.x) + 1,
      bottom: Math.max(s.y, c.y) + 1,
    };
  }
  const toRight = c.x >= s.x;
  const toBottom = c.y >= s.y;
  const roomX = toRight ? bounds.right - s.x : s.x - bounds.left + 1;
  const roomY = toBottom ? bounds.bottom - s.y : s.y - bounds.top + 1;
  const side = Math.min(Math.max(Math.abs(c.x - s.x), Math.abs(c.y - s.y)) + 1, roomX, roomY);
  const left = toRight ? s.x : s.x - side + 1;
  const top = toBottom ? s.y : s.y - side + 1;
  return { left, top, right: left + side, bottom: top + side };
}

/** Moves a rectangle without resizing it; it stops at the edges of `bounds`. */
export function moveRect(rect: PxRect, dx: number, dy: number, bounds: PxRect): PxRect {
  const width = Math.min(rectWidth(rect), rectWidth(bounds));
  const height = Math.min(rectHeight(rect), rectHeight(bounds));
  const left = clamp(rect.left + Math.round(dx), bounds.left, bounds.right - width);
  const top = clamp(rect.top + Math.round(dy), bounds.top, bounds.bottom - height);
  return { left, top, right: left + width, bottom: top + height };
}

/**
 * Drags the edge or corner `handle` of `rect` onto the pixel `point`, which then belongs to
 * the rectangle. The opposite side stays put and the rectangle never gets thinner than a pixel.
 */
export function resizeRect(
  rect: PxRect,
  handle: HandleId,
  point: PxPoint,
  bounds: PxRect,
): PxRect {
  const p = clampPoint(point, bounds);
  const next = { ...rect };
  if (handle.includes('w')) next.left = Math.min(p.x, rect.right - 1);
  if (handle.includes('e')) next.right = Math.max(p.x + 1, rect.left + 1);
  if (handle.includes('n')) next.top = Math.min(p.y, rect.bottom - 1);
  if (handle.includes('s')) next.bottom = Math.max(p.y + 1, rect.top + 1);
  return next;
}

/** The pixel a handle drags: the corner or edge pixel of `rect` it stands for. */
export function handleAnchor(rect: PxRect, handle: HandleId): PxPoint {
  const midX = Math.floor((rect.left + rect.right - 1) / 2);
  const midY = Math.floor((rect.top + rect.bottom - 1) / 2);
  return {
    x: handle.includes('w') ? rect.left : handle.includes('e') ? rect.right - 1 : midX,
    y: handle.includes('n') ? rect.top : handle.includes('s') ? rect.bottom - 1 : midY,
  };
}

/** Gives a rectangle a new size, keeping its top-left corner and staying inside `bounds`. */
export function resizeRectTo(rect: PxRect, width: number, height: number, bounds: PxRect): PxRect {
  const w = clamp(Math.round(width), 1, Math.max(1, bounds.right - rect.left));
  const h = clamp(Math.round(height), 1, Math.max(1, bounds.bottom - rect.top));
  return { left: rect.left, top: rect.top, right: rect.left + w, bottom: rect.top + h };
}

export function tupleToRect(tuple: readonly [number, number, number, number]): PxRect {
  return { left: tuple[0], top: tuple[1], right: tuple[2], bottom: tuple[3] };
}

export function translateRect(rect: PxRect, dx: number, dy: number): PxRect {
  return {
    left: rect.left + dx,
    top: rect.top + dy,
    right: rect.right + dx,
    bottom: rect.bottom + dy,
  };
}
