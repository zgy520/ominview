import type { SnapshotFramePayload, SnapshotWindowMeta } from '../../../types/snapshot';
import {
  clampPoint,
  containsPoint,
  intersectRects,
  isEmptyRect,
  moveRect,
  rectHeight,
  translateRect,
  tupleToRect,
  type PxPoint,
  type PxRect,
} from './geometry';

export interface StageMonitor {
  /** Stage pixels. */
  rect: PxRect;
  /** Display scaling: 1 at 100 %, 1.5 at 150 %. */
  scale: number;
  primary: boolean;
}

export interface StageWindow {
  /** Stage pixels. */
  rect: PxRect;
  /** Child windows in Z-order, front first. */
  children: StageWindow[];
}

/**
 * A frozen desktop frame with everything around it in stage pixels: physical pixels counted
 * from the frame's top-left corner. `origin` leads back to desktop coordinates.
 */
export interface SnapshotFrame {
  width: number;
  height: number;
  /** Top-down RGBA rows. */
  rgba: Uint8ClampedArray;
  /** Desktop coordinates of the top-left pixel. */
  origin: PxPoint;
  /** Never empty. */
  monitors: StageMonitor[];
  /** Top-level windows in Z-order, front first. */
  windows: StageWindow[];
  /** Where the pointer was when the desktop froze; `null` when unknown or off the frame. */
  cursor: PxPoint | null;
}

export function frameBounds(frame: Pick<SnapshotFrame, 'width' | 'height'>): PxRect {
  return { left: 0, top: 0, right: frame.width, bottom: frame.height };
}

function toStageWindows(
  nodes: SnapshotWindowMeta[] | undefined,
  dx: number,
  dy: number,
  container: PxRect,
): StageWindow[] {
  const out: StageWindow[] = [];
  for (const node of nodes ?? []) {
    const rect = intersectRects(translateRect(tupleToRect(node.r), dx, dy), container);
    if (isEmptyRect(rect)) continue;
    out.push({ rect, children: toStageWindows(node.c, dx, dy, rect) });
  }
  return out;
}

/**
 * Turns a payload from the shell into a frame in stage pixels. A payload without usable
 * metadata is treated as one monitor of scale `fallbackScale` with no windows on it.
 */
export function buildSnapshotFrame(payload: SnapshotFramePayload, fallbackScale = 1): SnapshotFrame {
  const bounds = frameBounds(payload);
  const meta = payload.meta;
  const origin = meta ? { x: meta.origin[0], y: meta.origin[1] } : { x: 0, y: 0 };

  const monitors: StageMonitor[] = [];
  for (const monitor of meta?.monitors ?? []) {
    const rect = intersectRects(
      translateRect(tupleToRect(monitor.rect), -origin.x, -origin.y),
      bounds,
    );
    if (!isEmptyRect(rect)) {
      monitors.push({ rect, scale: monitor.scale, primary: monitor.primary });
    }
  }
  if (monitors.length === 0) {
    monitors.push({ rect: bounds, scale: fallbackScale > 0 ? fallbackScale : 1, primary: true });
  }

  const cursor = meta ? { x: meta.cursor[0] - origin.x, y: meta.cursor[1] - origin.y } : null;
  return {
    width: payload.width,
    height: payload.height,
    rgba: payload.rgba,
    origin,
    monitors,
    windows: toStageWindows(meta?.windows, -origin.x, -origin.y, bounds),
    cursor: cursor && containsPoint(bounds, cursor) ? cursor : null,
  };
}

/**
 * The monitor showing `point`. A point on no monitor, as in the gap beside a smaller screen,
 * belongs to the nearest one.
 */
export function monitorAt(monitors: readonly StageMonitor[], point: PxPoint): StageMonitor {
  let nearest = monitors[0];
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const monitor of monitors) {
    const { rect } = monitor;
    if (containsPoint(rect, point)) return monitor;
    const dx = Math.max(rect.left - point.x, 0, point.x - (rect.right - 1));
    const dy = Math.max(rect.top - point.y, 0, point.y - (rect.bottom - 1));
    const distance = dx * dx + dy * dy;
    if (distance < nearestDistance) {
      nearest = monitor;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/**
 * Clamps `point` to the visible union of `monitors` within `bounds`, keeping pointer drags
 * and handles out of off-monitor dead zones in mixed-resolution layouts.
 */
export function clampPointToMonitors(
  point: PxPoint,
  monitors: readonly StageMonitor[],
  bounds: PxRect,
): PxPoint {
  const clamped = clampPoint(point, bounds);
  if (monitors.some((monitor) => containsPoint(monitor.rect, clamped))) {
    return clamped;
  }
  return clampPoint(clamped, monitorAt(monitors, clamped).rect);
}

/**
 * Common vertical band shared by all monitors overlapping `rect` horizontally.
 * Returns `null` when no monitor overlaps horizontally or their vertical intersection is empty.
 */
export function verticalBoundsForRect(
  monitors: readonly StageMonitor[],
  rect: PxRect,
): { top: number; bottom: number } | null {
  let top = Number.NEGATIVE_INFINITY;
  let bottom = Number.POSITIVE_INFINITY;
  let any = false;
  for (const monitor of monitors) {
    if (monitor.rect.left < rect.right && monitor.rect.right > rect.left) {
      any = true;
      top = Math.max(top, monitor.rect.top);
      bottom = Math.min(bottom, monitor.rect.bottom);
    }
  }
  if (!any || bottom <= top) return null;
  return { top, bottom };
}

/**
 * Moves `rect` by `(dx, dy)` within `bounds`, keeping it out of off-monitor dead zones
 * vertically when the spanned monitors share a shorter vertical band.
 */
export function moveRectInMonitors(
  rect: PxRect,
  dx: number,
  dy: number,
  bounds: PxRect,
  monitors: readonly StageMonitor[],
): PxRect {
  const moved = moveRect(rect, dx, dy, bounds);
  const band = verticalBoundsForRect(monitors, moved);
  const height = rectHeight(moved);
  if (!band || height > band.bottom - band.top) {
    return moved;
  }
  const top = Math.max(band.top, Math.min(moved.top, band.bottom - height));
  return { ...moved, top, bottom: top + height };
}
