import type { HandleId, PxPoint, PxRect } from './geometry';

/**
 * Annotations drawn onto a capture. Coordinates are image pixels, the same as stage pixels;
 * line widths and text sizes are image pixels too, whatever the scaling of the monitor.
 */

export type ArrowStyle = 'line' | 'wave' | 'arrow' | 'bold';

export const ARROW_STYLES: readonly ArrowStyle[] = ['line', 'wave', 'arrow', 'bold'];

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Stroked {
  color: string;
  /** Line width. */
  width: number;
}

/** `x, y, w, h` describe the middle of the rectangle's line. */
export interface RectElement extends Box, Stroked {
  id: string;
  kind: 'rect';
}

/** The ellipse inscribed in `x, y, w, h`, which again is the middle of its line. */
export interface EllipseElement extends Box, Stroked {
  id: string;
  kind: 'ellipse';
}

/** A line from the tail `(x1, y1)` to the tip `(x2, y2)`, drawn in one of four styles. */
export interface ArrowElement extends Stroked {
  id: string;
  kind: 'arrow';
  style: ArrowStyle;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PenElement extends Stroked {
  id: string;
  kind: 'pen';
  points: PxPoint[];
}

/** `x, y, w, h` is the box around the text, padding included; it is filled when `fill` is set. */
export interface TextElement extends Box {
  id: string;
  kind: 'text';
  text: string;
  color: string;
  fontPt: number;
  fill: boolean;
}

/**
 * A pixelated part of the image: the box itself, or with `stroke` a line smeared through it,
 * `stroke.width` wide. The box of a smeared line is the box around its points.
 */
export interface MosaicElement extends Box {
  id: string;
  kind: 'mosaic';
  /** Side of one block. */
  block: number;
  stroke?: { points: PxPoint[]; width: number };
}

/**
 * A spotlight: everything in the selection except the highlighted areas is darkened. All
 * highlights share that one dark layer; `dim` is how dark it is, from 0 to 1.
 */
export interface HighlightElement extends Box {
  id: string;
  kind: 'highlight';
  shape: 'rect' | 'ellipse';
  dim: number;
}

/** Words tiled over the whole selection. There is at most one, and it has no place of its own. */
export interface WatermarkElement {
  id: string;
  kind: 'watermark';
  text: string;
  color: string;
  /** From 0 (invisible) to 1. */
  opacity: number;
}

export type SnapshotElement =
  | RectElement
  | EllipseElement
  | ArrowElement
  | PenElement
  | TextElement
  | MosaicElement
  | HighlightElement
  | WatermarkElement;

/** What a handle of a selected element moves: a side or corner of its box, or an end of a line. */
export type ElementHandleId = HandleId | 'start' | 'end';

export interface ElementHandle {
  id: ElementHandleId;
  x: number;
  y: number;
}

let elementSeq = 0;

export function nextElementId(): string {
  elementSeq += 1;
  return `el-${elementSeq}`;
}

/**
 * The box covering the pixels `a` and `b` and everything between them: its size is the
 * distance plus one. With `square` the longer side wins and the box grows from `a` in the
 * direction of the drag.
 */
export function boxFromPixels(a: PxPoint, b: PxPoint, square = false): Box {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (square) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = dx < 0 ? -side : side;
    dy = dy < 0 ? -side : side;
  }
  return {
    x: Math.min(a.x, a.x + dx),
    y: Math.min(a.y, a.y + dy),
    w: Math.abs(dx) + 1,
    h: Math.abs(dy) + 1,
  };
}

/** `to`, moved onto the nearest line through `from` at a multiple of 45 degrees. */
export function constrainLine(from: PxPoint, to: PxPoint): PxPoint {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return to;
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return {
    x: Math.round(from.x + Math.cos(angle) * length),
    y: Math.round(from.y + Math.sin(angle) * length),
  };
}

/** The box around the points of a line. */
export function pointsBounds(points: readonly PxPoint[]): Box {
  if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = points[0].x;
  let maxX = minX;
  let minY = points[0].y;
  let maxY = minY;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * The box around an element's geometry; the width of its line is not included. A watermark
 * has no geometry: its box is empty.
 */
export function elementBounds(el: SnapshotElement): Box {
  if (el.kind === 'arrow') {
    return {
      x: Math.min(el.x1, el.x2),
      y: Math.min(el.y1, el.y2),
      w: Math.abs(el.x2 - el.x1),
      h: Math.abs(el.y2 - el.y1),
    };
  }
  if (el.kind === 'pen') return pointsBounds(el.points);
  if (el.kind === 'watermark') return { x: 0, y: 0, w: 0, h: 0 };
  return { x: el.x, y: el.y, w: el.w, h: el.h };
}

function shiftPoints(points: readonly PxPoint[], dx: number, dy: number): PxPoint[] {
  return points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

export function moveElement<T extends SnapshotElement>(el: T, dx: number, dy: number): T {
  if ((dx === 0 && dy === 0) || el.kind === 'watermark') return el;
  if (el.kind === 'arrow') {
    return { ...el, x1: el.x1 + dx, y1: el.y1 + dy, x2: el.x2 + dx, y2: el.y2 + dy };
  }
  if (el.kind === 'pen') return { ...el, points: shiftPoints(el.points, dx, dy) };
  if (el.kind === 'mosaic' && el.stroke) {
    return {
      ...el,
      x: el.x + dx,
      y: el.y + dy,
      stroke: { ...el.stroke, points: shiftPoints(el.stroke.points, dx, dy) },
    };
  }
  return { ...el, x: el.x + dx, y: el.y + dy };
}

/**
 * An element pushed back far enough that `margin` pixels of its box stay inside `area`: one
 * that left the selected area entirely could be neither seen nor grabbed again.
 */
export function keepReachable<T extends SnapshotElement>(el: T, area: PxRect, margin: number): T {
  const box = elementBounds(el);
  let dx = 0;
  let dy = 0;
  if (box.x > area.right - margin) dx = area.right - margin - box.x;
  else if (box.x + box.w < area.left + margin) dx = area.left + margin - (box.x + box.w);
  if (box.y > area.bottom - margin) dy = area.bottom - margin - box.y;
  else if (box.y + box.h < area.top + margin) dy = area.top + margin - (box.y + box.h);
  return moveElement(el, dx, dy);
}

const BOX_HANDLES: readonly HandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

function boxHandlePoint(box: Box, handle: HandleId): PxPoint {
  return {
    x: handle.includes('w') ? box.x : handle.includes('e') ? box.x + box.w : box.x + box.w / 2,
    y: handle.includes('n') ? box.y : handle.includes('s') ? box.y + box.h : box.y + box.h / 2,
  };
}

/** Whether an element is moved as a whole only: it has no handles to reshape it by. */
function isRigid(el: SnapshotElement): boolean {
  return el.kind === 'text' || el.kind === 'watermark' || (el.kind === 'mosaic' && !!el.stroke);
}

/**
 * The handles a selected element shows: the eight of its box, or the two ends of a line.
 * A text and a smeared line have none; they are moved as a whole.
 */
export function elementHandles(el: SnapshotElement): ElementHandle[] {
  if (isRigid(el)) return [];
  if (el.kind === 'arrow') {
    return [
      { id: 'start', x: el.x1, y: el.y1 },
      { id: 'end', x: el.x2, y: el.y2 },
    ];
  }
  const box = elementBounds(el);
  return BOX_HANDLES.map((id) => ({ id, ...boxHandlePoint(box, id) }));
}

/** Where `value` of the span `from0..from1` lands in the span `to0..to1`. */
function remap(value: number, from0: number, from1: number, to0: number, to1: number): number {
  if (from1 === from0) return to0;
  return to0 + ((value - from0) / (from1 - from0)) * (to1 - to0);
}

/**
 * Drags the handle `handle` of `el` to `point`. The opposite side stays where it is; dragging
 * past it turns the element over. Always applied to the element as it was when the drag began.
 */
export function resizeElement<T extends SnapshotElement>(
  el: T,
  handle: ElementHandleId,
  point: PxPoint,
): T {
  if (isRigid(el)) return el;
  if (el.kind === 'arrow') {
    if (handle === 'start') return { ...el, x1: point.x, y1: point.y };
    if (handle === 'end') return { ...el, x2: point.x, y2: point.y };
    return el;
  }
  if (handle === 'start' || handle === 'end') return el;

  const box = elementBounds(el);
  let x0 = box.x;
  let x1 = box.x + box.w;
  let y0 = box.y;
  let y1 = box.y + box.h;
  if (handle.includes('w')) x0 = point.x;
  if (handle.includes('e')) x1 = point.x;
  if (handle.includes('n')) y0 = point.y;
  if (handle.includes('s')) y1 = point.y;

  if (el.kind === 'pen') {
    return {
      ...el,
      points: el.points.map((p) => ({
        x: remap(p.x, box.x, box.x + box.w, x0, x1),
        y: remap(p.y, box.y, box.y + box.h, y0, y1),
      })),
    };
  }
  return {
    ...el,
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  };
}

/** Whether an element has a line whose width can be set. */
export function isStroked(
  el: SnapshotElement,
): el is RectElement | EllipseElement | ArrowElement | PenElement {
  return el.kind === 'rect' || el.kind === 'ellipse' || el.kind === 'arrow' || el.kind === 'pen';
}

export function replaceElement(
  elements: readonly SnapshotElement[],
  next: SnapshotElement,
): SnapshotElement[] {
  return elements.map((el) => (el.id === next.id ? next : el));
}

export function removeElement(
  elements: readonly SnapshotElement[],
  id: string,
): SnapshotElement[] {
  return elements.filter((el) => el.id !== id);
}
