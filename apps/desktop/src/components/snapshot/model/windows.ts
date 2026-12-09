import { HANDLE } from '../tokens';
import { monitorAt, type SnapshotFrame, type StageWindow } from './frame';
import {
  containsPoint,
  intersectRects,
  isEmptyRect,
  rectHeight,
  rectWidth,
  type PxPoint,
  type PxRect,
} from './geometry';

function deepestAt(node: StageWindow, point: PxPoint): PxRect {
  for (const child of node.children) {
    if (containsPoint(child.rect, point)) return deepestAt(child, point);
  }
  return node.rect;
}

/**
 * The window under `point`: the frontmost top-level window there and, inside it, the deepest
 * child window that still contains the point. `null` when no window is there.
 */
export function pickWindowRect(windows: readonly StageWindow[], point: PxPoint): PxRect | null {
  for (const win of windows) {
    if (containsPoint(win.rect, point)) return deepestAt(win, point);
  }
  return null;
}

/**
 * What hovering at `point` offers to capture: the window or control under the pointer, cut to
 * the monitor the pointer is on, or that whole monitor when nothing else is there.
 */
export function detectTarget(frame: SnapshotFrame, point: PxPoint): PxRect {
  const monitor = monitorAt(frame.monitors, point);
  const picked = pickWindowRect(frame.windows, point);
  if (!picked) return monitor.rect;
  const visible = intersectRects(picked, monitor.rect);
  return isEmptyRect(visible) ? monitor.rect : visible;
}

/** Small detected controls are outlined without handles, which would cover them. */
export function detectionShowsHandles(rect: PxRect): boolean {
  return Math.min(rectWidth(rect), rectHeight(rect)) >= HANDLE.minSide;
}
