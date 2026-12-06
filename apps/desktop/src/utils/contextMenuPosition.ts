/**
 * Clamps a fixed-position context menu inside the visible viewport.
 * Flips upward/leftward when space near the bottom/right edge is tight so menu items are never clipped.
 */
export function clampContextMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  margin = 8,
): { x: number; y: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;

  let clampedX = x;
  if (x + menuWidth + margin > vw) {
    clampedX = Math.max(margin, x - menuWidth);
  }
  clampedX = Math.max(margin, Math.min(clampedX, Math.max(margin, vw - menuWidth - margin)));

  let clampedY = y;
  if (y + menuHeight + margin > vh) {
    clampedY = Math.max(margin, y - menuHeight);
  }
  clampedY = Math.max(margin, Math.min(clampedY, Math.max(margin, vh - menuHeight - margin)));

  return { x: Math.round(clampedX), y: Math.round(clampedY) };
}
