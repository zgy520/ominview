import type { Box, HighlightElement, SnapshotElement } from '../model/elements';
import type { PxRect } from '../model/geometry';

/**
 * The spotlight of the highlight tool: one dark layer over the selection with a hole for every
 * highlighted area. It lies above the picture and its pixelation and below everything drawn.
 */
export interface DimLayer {
  /** How dark the layer is, from 0 to 1. */
  dim: number;
  holes: { shape: 'rect' | 'ellipse'; box: Box }[];
}

/** The dark layer the highlights among `elements` ask for, or `null` without a highlight. */
export function dimLayer(elements: readonly SnapshotElement[]): DimLayer | null {
  const highlights = elements.filter((el): el is HighlightElement => el.kind === 'highlight');
  if (highlights.length === 0) return null;
  return {
    // All highlights share the layer; the one drawn last says how dark it is.
    dim: highlights[highlights.length - 1].dim,
    holes: highlights.map((el) => ({
      shape: el.shape,
      box: { x: el.x, y: el.y, w: el.w, h: el.h },
    })),
  };
}

/** Samples per pixel side where the edge of an ellipse crosses a pixel. */
const SAMPLES = 4;

/** The part of the pixel at `(x, y)` that lies inside the ellipse of `box`, from 0 to 1. */
function ellipseCoverage(x: number, y: number, box: Box): number {
  const rx = box.w / 2;
  const ry = box.h / 2;
  if (rx <= 0 || ry <= 0) return 0;
  const cx = box.x + rx;
  const cy = box.y + ry;
  const inside = (px: number, py: number) => {
    const nx = (px - cx) / rx;
    const ny = (py - cy) / ry;
    return nx * nx + ny * ny <= 1;
  };
  const corners =
    Number(inside(x, y)) + Number(inside(x + 1, y)) + Number(inside(x, y + 1)) + Number(inside(x + 1, y + 1));
  // A pixel with all corners on one side is taken as wholly on that side, unless the ellipse
  // is so small that it could hide between them.
  if (corners === 4) return 1;
  if (corners === 0 && (rx > 1 || ry > 1) && !inside(x + 0.5, y + 0.5)) return 0;
  let hits = 0;
  for (let sy = 0; sy < SAMPLES; sy += 1) {
    for (let sx = 0; sx < SAMPLES; sx += 1) {
      if (inside(x + (sx + 0.5) / SAMPLES, y + (sy + 0.5) / SAMPLES)) hits += 1;
    }
  }
  return hits / (SAMPLES * SAMPLES);
}

/**
 * Darkens the pixels of `rgba`, which shows the part `rect` of the picture, outside the holes
 * of the layer. Changes the buffer in place.
 */
export function applyDimLayer(rgba: Uint8ClampedArray, rect: PxRect, layer: DimLayer): void {
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  if (width <= 0 || height <= 0 || layer.dim <= 0) return;
  // How much of every pixel is lit: the largest share any hole gives it.
  const lit = new Float32Array(width * height);
  for (const hole of layer.holes) {
    const x0 = Math.max(rect.left, Math.floor(hole.box.x));
    const y0 = Math.max(rect.top, Math.floor(hole.box.y));
    const x1 = Math.min(rect.right, Math.ceil(hole.box.x + hole.box.w));
    const y1 = Math.min(rect.bottom, Math.ceil(hole.box.y + hole.box.h));
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const share = hole.shape === 'ellipse' ? ellipseCoverage(x, y, hole.box) : 1;
        const idx = (y - rect.top) * width + (x - rect.left);
        if (share > lit[idx]) lit[idx] = share;
      }
    }
  }
  for (let i = 0; i < lit.length; i += 1) {
    const keep = 1 - layer.dim * (1 - lit[i]);
    if (keep === 1) continue;
    const idx = i * 4;
    rgba[idx] = Math.round(rgba[idx] * keep);
    rgba[idx + 1] = Math.round(rgba[idx + 1] * keep);
    rgba[idx + 2] = Math.round(rgba[idx + 2] * keep);
  }
}
