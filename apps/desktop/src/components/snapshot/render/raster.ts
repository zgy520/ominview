import type { MosaicElement, SnapshotElement } from '../model/elements';
import type { PxPoint, PxRect } from '../model/geometry';

/**
 * The picture under the drawn shapes: the frozen frame with its pixelated regions. Computed
 * the same way for the screen and for the export.
 */

export interface RasterSource {
  width: number;
  height: number;
  /** Top-down RGBA rows. */
  rgba: Uint8ClampedArray;
}

/**
 * A region to pixelate: blocks of `block` pixels a side, counted from the corner of its box.
 * With `stroke` only the blocks along that line are pixelated, `stroke.width` across, and
 * they are counted from the line's first point.
 */
export interface MosaicRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  block: number;
  stroke?: { points: readonly PxPoint[]; width: number };
}

export function mosaicRegions(elements: readonly SnapshotElement[]): MosaicRegion[] {
  return elements
    .filter((el): el is MosaicElement => el.kind === 'mosaic')
    .map((el) => ({ x: el.x, y: el.y, w: el.w, h: el.h, block: el.block, stroke: el.stroke }));
}

function clampRect(rect: PxRect, src: RasterSource): PxRect {
  const left = Math.max(0, Math.min(src.width, Math.floor(rect.left)));
  const top = Math.max(0, Math.min(src.height, Math.floor(rect.top)));
  return {
    left,
    top,
    right: Math.max(left, Math.min(src.width, Math.ceil(rect.right))),
    bottom: Math.max(top, Math.min(src.height, Math.ceil(rect.bottom))),
  };
}

/** The pixels a region may change: its box, or the box around its line and the line's width. */
export function regionRect(region: MosaicRegion): PxRect {
  if (!region.stroke) {
    return {
      left: region.x,
      top: region.y,
      right: region.x + region.w,
      bottom: region.y + region.h,
    };
  }
  // Whole blocks are pixelated, so the line reaches up to a block beyond its own width.
  const reach = Math.ceil(region.stroke.width / 2) + region.block;
  return {
    left: region.x - reach,
    top: region.y - reach,
    right: region.x + region.w + reach + 1,
    bottom: region.y + region.h + reach + 1,
  };
}

/** The smallest rectangle around all regions, or `null` without any. */
export function regionsBounds(regions: readonly MosaicRegion[]): PxRect | null {
  let bounds: PxRect | null = null;
  for (const region of regions) {
    const rect = regionRect(region);
    bounds = bounds
      ? {
          left: Math.min(bounds.left, rect.left),
          top: Math.min(bounds.top, rect.top),
          right: Math.max(bounds.right, rect.right),
          bottom: Math.max(bounds.bottom, rect.bottom),
        }
      : rect;
  }
  return bounds;
}

function distanceToSegmentSq(px: number, py: number, a: PxPoint, b: PxPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lengthSq));
  const ex = px - (a.x + t * dx);
  const ey = py - (a.y + t * dy);
  return ex * ex + ey * ey;
}

/**
 * The blocks of a grid that lie on a line: those whose middle is within half the line's width
 * of one of its parts. The grid has `cols` by `rows` blocks of `block` pixels and starts at
 * `(originX, originY)`; the result holds a 1 for every block on the line, row by row.
 */
function strokeBlocks(
  points: readonly PxPoint[],
  width: number,
  block: number,
  originX: number,
  originY: number,
  cols: number,
  rows: number,
): Uint8Array {
  const marked = new Uint8Array(cols * rows);
  const half = width / 2;
  const limit = half * half;
  const last = Math.max(1, points.length - 1);
  for (let i = 1; i <= last; i += 1) {
    const a = points[i - 1];
    // A line of a single point is a dot.
    const b = points[i] ?? a;
    // Only the blocks around this part can lie on it.
    const col0 = Math.max(0, Math.ceil((Math.min(a.x, b.x) - half - originX) / block - 0.5));
    const col1 = Math.min(cols - 1, Math.floor((Math.max(a.x, b.x) + half - originX) / block - 0.5));
    const row0 = Math.max(0, Math.ceil((Math.min(a.y, b.y) - half - originY) / block - 0.5));
    const row1 = Math.min(rows - 1, Math.floor((Math.max(a.y, b.y) + half - originY) / block - 0.5));
    for (let row = row0; row <= row1; row += 1) {
      const cy = originY + (row + 0.5) * block;
      for (let col = col0; col <= col1; col += 1) {
        const idx = row * cols + col;
        if (marked[idx] === 1) continue;
        if (distanceToSegmentSq(originX + (col + 0.5) * block, cy, a, b) <= limit) marked[idx] = 1;
      }
    }
  }
  return marked;
}

/**
 * The pixels of `rect` (clamped to the picture) with every region pixelated: each block takes
 * the average color of the original pixels it covers. Blocks are counted from the region's
 * corner and every region reads the original picture, so the result does not depend on which
 * part is asked for; where regions overlap, the later one shows.
 */
export function composeRaster(
  src: RasterSource,
  regions: readonly MosaicRegion[],
  rect: PxRect,
): { rect: PxRect; width: number; height: number; rgba: Uint8ClampedArray } {
  const out = clampRect(rect, src);
  const width = out.right - out.left;
  const height = out.bottom - out.top;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const from = ((out.top + row) * src.width + out.left) * 4;
    rgba.set(src.rgba.subarray(from, from + width * 4), row * width * 4);
  }

  for (const region of regions) {
    const block = Math.max(2, Math.round(region.block));
    const { stroke } = region;
    const cover = regionRect(region);
    const area = clampRect(cover, src);
    // The grid of a box starts at its corner. That of a line starts at the line's first point,
    // which stays put while the line grows, so blocks already pixelated do not shift.
    const anchor = stroke?.points[0] ?? { x: region.x, y: region.y };
    const firstX = anchor.x - Math.ceil((anchor.x - cover.left) / block) * block;
    const firstY = anchor.y - Math.ceil((anchor.y - cover.top) / block) * block;
    const cols = Math.max(0, Math.ceil((area.right - firstX) / block));
    const rows = Math.max(0, Math.ceil((area.bottom - firstY) / block));
    const onStroke = stroke
      ? strokeBlocks(stroke.points, stroke.width, block, firstX, firstY, cols, rows)
      : null;
    for (let row = 0; row < rows; row += 1) {
      const gy = firstY + row * block;
      const by = Math.max(gy, area.top);
      const byEnd = Math.min(area.bottom, gy + block);
      if (byEnd <= by || byEnd <= out.top || by >= out.bottom) continue;
      for (let col = 0; col < cols; col += 1) {
        const gx = firstX + col * block;
        const bx = Math.max(gx, area.left);
        const bxEnd = Math.min(area.right, gx + block);
        if (bxEnd <= bx || bxEnd <= out.left || bx >= out.right) continue;
        if (onStroke && onStroke[row * cols + col] === 0) continue;

        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let y = by; y < byEnd; y += 1) {
          let idx = (y * src.width + bx) * 4;
          for (let x = bx; x < bxEnd; x += 1, idx += 4) {
            r += src.rgba[idx];
            g += src.rgba[idx + 1];
            b += src.rgba[idx + 2];
            a += src.rgba[idx + 3];
          }
        }
        const count = (byEnd - by) * (bxEnd - bx);
        const color = [
          Math.round(r / count),
          Math.round(g / count),
          Math.round(b / count),
          Math.round(a / count),
        ];

        const x0 = Math.max(bx, out.left);
        const x1 = Math.min(bxEnd, out.right);
        for (let y = Math.max(by, out.top); y < Math.min(byEnd, out.bottom); y += 1) {
          let idx = ((y - out.top) * width + (x0 - out.left)) * 4;
          for (let x = x0; x < x1; x += 1, idx += 4) {
            rgba[idx] = color[0];
            rgba[idx + 1] = color[1];
            rgba[idx + 2] = color[2];
            rgba[idx + 3] = color[3];
          }
        }
      }
    }
  }
  return { rect: out, width, height, rgba };
}
