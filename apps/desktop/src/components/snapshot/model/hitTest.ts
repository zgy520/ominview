import {
  elementBounds,
  elementHandles,
  type Box,
  type ElementHandleId,
  type SnapshotElement,
} from './elements';
import type { PxPoint } from './geometry';

export interface ElementHit {
  id: string;
  /** `body`: the element is moved as a whole; otherwise the handle that was grabbed. */
  part: 'body' | ElementHandleId;
}

export interface HitOptions {
  /** How far from an element's line a point still counts as on it. */
  tolerance: number;
  /** How far from a handle's middle a point still grabs the handle. */
  handleRadius: number;
  /** The selected element shows its handles: they can be grabbed off its line too. */
  selectedId: string | null;
}

function distanceToSegment(p: PxPoint, a: PxPoint, b: PxPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distanceToBoxBorder(p: PxPoint, box: Box): number {
  const right = box.x + box.w;
  const bottom = box.y + box.h;
  const outsideX = Math.max(box.x - p.x, 0, p.x - right);
  const outsideY = Math.max(box.y - p.y, 0, p.y - bottom);
  if (outsideX > 0 || outsideY > 0) return Math.hypot(outsideX, outsideY);
  return Math.min(p.x - box.x, right - p.x, p.y - box.y, bottom - p.y);
}

/** Close enough for hit testing: exact for circles, slightly off along flat ellipses. */
function distanceToEllipse(p: PxPoint, box: Box): number {
  const rx = box.w / 2;
  const ry = box.h / 2;
  const cx = box.x + rx;
  const cy = box.y + ry;
  if (rx < 0.5 || ry < 0.5) {
    return distanceToSegment(p, { x: box.x, y: box.y }, { x: box.x + box.w, y: box.y + box.h });
  }
  const radial = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
  return Math.abs(radial - 1) * Math.min(rx, ry);
}

function distanceToPolyline(p: PxPoint, points: readonly PxPoint[]): number {
  if (points.length === 0) return Number.POSITIVE_INFINITY;
  if (points.length === 1) return Math.hypot(p.x - points[0].x, p.y - points[0].y);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < points.length; i += 1) {
    best = Math.min(best, distanceToSegment(p, points[i - 1], points[i]));
  }
  return best;
}

/**
 * Distance from `p` to what can be grabbed of an element: its line, or for a text its whole
 * box. The inside of a hollow shape is not part of it, so new elements can be drawn there.
 * A watermark cannot be grabbed at all.
 */
export function distanceToElement(el: SnapshotElement, p: PxPoint): number {
  switch (el.kind) {
    case 'rect':
      return distanceToBoxBorder(p, el);
    case 'mosaic':
      return el.stroke ? distanceToPolyline(p, el.stroke.points) : distanceToBoxBorder(p, el);
    case 'highlight':
      return el.shape === 'ellipse' ? distanceToEllipse(p, el) : distanceToBoxBorder(p, el);
    case 'ellipse':
      return distanceToEllipse(p, el);
    case 'arrow':
      return distanceToSegment(p, { x: el.x1, y: el.y1 }, { x: el.x2, y: el.y2 });
    case 'pen':
      return distanceToPolyline(p, el.points);
    case 'text': {
      const box = elementBounds(el);
      const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.w));
      const dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.h));
      return Math.hypot(dx, dy);
    }
    case 'watermark':
      return Number.POSITIVE_INFINITY;
  }
}

/** Half the width of what is drawn along an element's line. */
function lineHalfWidth(el: SnapshotElement): number {
  if (el.kind === 'mosaic') return el.stroke ? el.stroke.width / 2 : 0;
  return 'width' in el ? el.width / 2 : 0;
}

function handleAt(el: SnapshotElement, p: PxPoint, radius: number): ElementHandleId | null {
  let best: ElementHandleId | null = null;
  let bestDistance = radius;
  for (const handle of elementHandles(el)) {
    const distance = Math.hypot(p.x - handle.x, p.y - handle.y);
    if (distance <= bestDistance) {
      best = handle.id;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * What a press at `p` grabs. The handles of the selected element come first; then the elements
 * from front to back, where a press on the line near a handle's place grabs that handle.
 */
export function hitTestElements(
  elements: readonly SnapshotElement[],
  p: PxPoint,
  options: HitOptions,
): ElementHit | null {
  const selected = options.selectedId
    ? elements.find((el) => el.id === options.selectedId)
    : undefined;
  if (selected) {
    const handle = handleAt(selected, p, options.handleRadius);
    if (handle) return { id: selected.id, part: handle };
  }
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const el = elements[i];
    if (distanceToElement(el, p) > lineHalfWidth(el) + options.tolerance) continue;
    return { id: el.id, part: handleAt(el, p, options.handleRadius) ?? 'body' };
  }
  return null;
}
