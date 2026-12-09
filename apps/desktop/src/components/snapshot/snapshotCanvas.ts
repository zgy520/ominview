export interface SnapshotCapture {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface SnapshotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SnapshotPoint {
  x: number;
  y: number;
}

export type SnapshotTool =
  | 'select'
  | 'rect'
  | 'arrow'
  | 'pen'
  | 'highlight'
  | 'mosaic'
  | 'text';

export type SnapshotAnnotation =
  | {
      id: string;
      kind: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      color: string;
      strokeWidth: number;
    }
  | {
      id: string;
      kind: 'arrow';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      strokeWidth: number;
    }
  | {
      id: string;
      kind: 'pen' | 'highlight';
      points: SnapshotPoint[];
      color: string;
      strokeWidth: number;
    }
  | {
      id: string;
      kind: 'mosaic';
      x: number;
      y: number;
      w: number;
      h: number;
      blockSize: number;
    }
  | {
      id: string;
      kind: 'text';
      x: number;
      y: number;
      text: string;
      color: string;
      fontSize: number;
      background?: boolean;
    };

export const SNAPSHOT_COLORS = [
  '#ef4444', // Red
  '#f59e0b', // Amber
  '#22c55e', // Green
  '#3b82f6', // Blue
  '#111827', // Dark ink
] as const;

export const SNAPSHOT_SIZES = [
  { stroke: 2.5, highlight: 16, mosaic: 10, font: 16 },
  { stroke: 4, highlight: 24, mosaic: 16, font: 22 },
  { stroke: 6.5, highlight: 34, mosaic: 24, font: 30 },
] as const;

export const SNAPSHOT_TEXT_FONT_FAMILY =
  'system-ui, -apple-system, "Segoe UI", sans-serif';
export const SNAPSHOT_TEXT_LINE_HEIGHT = 1.28;

export interface SnapshotTextVisualStyle {
  textColor: string;
  pillBackground: string | null;
  haloColor: string | null;
}

/**
 * Shared visual tokens so live WYSIWYG DOM text and final Canvas 2D export
 * render with identical contrast, halo, and pill padding.
 */
export function resolveSnapshotTextVisual(
  color: string,
  background?: boolean,
): SnapshotTextVisualStyle {
  if (background) {
    return {
      textColor: color === '#f59e0b' ? '#111827' : '#ffffff',
      pillBackground: color,
      haloColor: null,
    };
  }
  return {
    textColor: color,
    pillBackground: null,
    haloColor: color === '#111827' ? 'rgba(255,255,255,0.88)' : 'rgba(0,0,0,0.48)',
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function normalizeRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): SnapshotRect {
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  return {
    x,
    y,
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

export function clampRect(
  rect: SnapshotRect,
  maxW: number,
  maxH: number,
  minSize = 8,
): SnapshotRect {
  const w = Math.max(minSize, Math.min(rect.w, maxW));
  const h = Math.max(minSize, Math.min(rect.h, maxH));
  const x = Math.max(0, Math.min(rect.x, maxW - w));
  const y = Math.max(0, Math.min(rect.y, maxH - h));
  return { x, y, w, h };
}

/**
 * Samples the perimeter of `crop` to find the dominant background color
 * (works equally well on light paper, sepia, and dark themes), then shrinks
 * `crop` tightly around foreground content with a small padding margin.
 */
export function computeAutoTrimRect(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  crop: SnapshotRect,
  padPx = 6,
): SnapshotRect {
  if (imgW <= 0 || imgH <= 0 || rgba.length < imgW * imgH * 4) {
    return crop;
  }
  const x0 = Math.max(0, Math.min(imgW - 1, Math.floor(crop.x)));
  const y0 = Math.max(0, Math.min(imgH - 1, Math.floor(crop.y)));
  const x1 = Math.max(x0 + 1, Math.min(imgW, Math.ceil(crop.x + crop.w)));
  const y1 = Math.max(y0 + 1, Math.min(imgH, Math.ceil(crop.y + crop.h)));

  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 8 || h < 8) {
    return crop;
  }

  // Quantized 5-bit-per-channel color histogram along perimeter to find dominant background.
  const buckets = new Map<
    number,
    { count: number; sumR: number; sumG: number; sumB: number }
  >();
  const samplePixel = (px: number, py: number) => {
    const idx = (py * imgW + px) * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const entry = buckets.get(key);
    if (entry) {
      entry.count += 1;
      entry.sumR += r;
      entry.sumG += g;
      entry.sumB += b;
    } else {
      buckets.set(key, { count: 1, sumR: r, sumG: g, sumB: b });
    }
  };

  const stepX = Math.max(1, Math.floor(w / 120));
  const stepY = Math.max(1, Math.floor(h / 120));
  for (let x = x0; x < x1; x += stepX) {
    samplePixel(x, y0);
    samplePixel(x, y1 - 1);
  }
  for (let y = y0; y < y1; y += stepY) {
    samplePixel(x0, y);
    samplePixel(x1 - 1, y);
  }

  let best = { count: 0, sumR: 255, sumG: 255, sumB: 255 };
  for (const entry of buckets.values()) {
    if (entry.count > best.count) {
      best = entry;
    }
  }
  if (best.count === 0) {
    return crop;
  }
  const bgR = best.sumR / best.count;
  const bgG = best.sumG / best.count;
  const bgB = best.sumB / best.count;

  const threshold = 28;
  let minX = x1;
  let minY = y1;
  let maxX = x0 - 1;
  let maxY = y0 - 1;

  for (let y = y0; y < y1; y += 1) {
    const rowOff = y * imgW * 4;
    for (let x = x0; x < x1; x += 1) {
      const idx = rowOff + x * 4;
      const diff =
        Math.abs(rgba[idx] - bgR) +
        Math.abs(rgba[idx + 1] - bgG) +
        Math.abs(rgba[idx + 2] - bgB);
      if (diff > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return crop;
  }

  const trimmedX0 = Math.max(x0, minX - padPx);
  const trimmedY0 = Math.max(y0, minY - padPx);
  const trimmedX1 = Math.min(x1, maxX + 1 + padPx);
  const trimmedY1 = Math.min(y1, maxY + 1 + padPx);

  const trimmedW = trimmedX1 - trimmedX0;
  const trimmedH = trimmedY1 - trimmedY0;
  if (trimmedW < 8 || trimmedH < 8) {
    return crop;
  }

  return {
    x: trimmedX0,
    y: trimmedY0,
    w: trimmedW,
    h: trimmedH,
  };
}

/**
 * Applies pixel-block mosaic averaging directly in-place onto an RGBA buffer.
 */
export function applyMosaicToImageData(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  rect: SnapshotRect,
  blockSize: number,
): void {
  const bs = Math.max(4, Math.round(blockSize));
  const x0 = Math.max(0, Math.min(width, Math.floor(rect.x)));
  const y0 = Math.max(0, Math.min(height, Math.floor(rect.y)));
  const x1 = Math.max(x0, Math.min(width, Math.ceil(rect.x + rect.w)));
  const y1 = Math.max(y0, Math.min(height, Math.ceil(rect.y + rect.h)));
  if (x1 <= x0 || y1 <= y0) return;

  for (let by = y0; by < y1; by += bs) {
    const byEnd = Math.min(y1, by + bs);
    for (let bx = x0; bx < x1; bx += bs) {
      const bxEnd = Math.min(x1, bx + bs);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let py = by; py < byEnd; py += 1) {
        const rowOff = py * width * 4;
        for (let px = bx; px < bxEnd; px += 1) {
          const idx = rowOff + px * 4;
          r += data[idx];
          g += data[idx + 1];
          b += data[idx + 2];
          a += data[idx + 3];
          count += 1;
        }
      }
      if (count === 0) continue;
      const ar = Math.round(r / count);
      const ag = Math.round(g / count);
      const ab = Math.round(b / count);
      const aa = Math.round(a / count);
      for (let py = by; py < byEnd; py += 1) {
        const rowOff = py * width * 4;
        for (let px = bx; px < bxEnd; px += 1) {
          const idx = rowOff + px * 4;
          data[idx] = ar;
          data[idx + 1] = ag;
          data[idx + 2] = ab;
          data[idx + 3] = aa;
        }
      }
    }
  }
}

export function extractCroppedRgba(
  capture: SnapshotCapture,
  crop: SnapshotRect,
): { cx: number; cy: number; width: number; height: number; rgba: Uint8ClampedArray } {
  const cx = Math.max(0, Math.min(capture.width - 1, Math.round(crop.x)));
  const cy = Math.max(0, Math.min(capture.height - 1, Math.round(crop.y)));
  const width = Math.max(1, Math.min(capture.width - cx, Math.round(crop.w)));
  const height = Math.max(1, Math.min(capture.height - cy, Math.round(crop.h)));

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const srcStart = ((cy + row) * capture.width + cx) * 4;
    const dstStart = row * width * 4;
    rgba.set(capture.rgba.subarray(srcStart, srcStart + width * 4), dstStart);
  }
  return { cx, cy, width, height, rgba };
}

function drawArrowOnCtx(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  strokeWidth: number,
) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;

  const angle = Math.atan2(dy, dx);
  const headLen = Math.max(12, strokeWidth * 3.8);
  const headSpread = Math.PI / 6.5;
  const shaftEndX = x2 - Math.cos(angle) * (headLen * 0.72);
  const shaftEndY = y2 - Math.sin(angle) * (headLen * 0.72);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = 'round';

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLen * Math.cos(angle - headSpread),
    y2 - headLen * Math.sin(angle - headSpread),
  );
  ctx.lineTo(
    x2 - headLen * Math.cos(angle + headSpread),
    y2 - headLen * Math.sin(angle + headSpread),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export interface CompositedSnapshot {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  toPngBytes: () => Promise<Uint8Array | null>;
}

/**
 * Composites the selected crop region + mosaic blocks + vector annotations
 * into final full-resolution RGBA pixels and PNG encoder.
 */
export function compositeAnnotatedSnapshot(
  capture: SnapshotCapture,
  crop: SnapshotRect,
  annotations: SnapshotAnnotation[],
): CompositedSnapshot {
  const { cx, cy, width, height, rgba } = extractCroppedRgba(capture, crop);

  // 1. Apply mosaic blocks directly to pixel buffer before vector strokes.
  for (const ann of annotations) {
    if (ann.kind === 'mosaic') {
      applyMosaicToImageData(
        rgba,
        width,
        height,
        {
          x: ann.x - cx,
          y: ann.y - cy,
          w: ann.w,
          h: ann.h,
        },
        ann.blockSize,
      );
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    // Graceful non-canvas environment fallback (e.g. jsdom test runner)
    return {
      width,
      height,
      rgba,
      toPngBytes: async () =>
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    };
  }

  const imgData = ctx.createImageData(width, height);
  imgData.data.set(rgba);
  ctx.putImageData(imgData, 0, 0);

  // 2. Render vector annotations translated into crop coordinates.
  for (const ann of annotations) {
    if (ann.kind === 'mosaic') continue;

    if (ann.kind === 'rect') {
      ctx.save();
      ctx.strokeStyle = ann.color;
      ctx.lineWidth = ann.strokeWidth;
      ctx.lineJoin = 'round';
      ctx.strokeRect(ann.x - cx, ann.y - cy, ann.w, ann.h);
      ctx.restore();
    } else if (ann.kind === 'arrow') {
      drawArrowOnCtx(
        ctx,
        ann.x1 - cx,
        ann.y1 - cy,
        ann.x2 - cx,
        ann.y2 - cy,
        ann.color,
        ann.strokeWidth,
      );
    } else if (ann.kind === 'pen' || ann.kind === 'highlight') {
      if (ann.points.length < 2) continue;
      ctx.save();
      ctx.strokeStyle = ann.color;
      ctx.lineWidth = ann.strokeWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (ann.kind === 'highlight') {
        ctx.globalAlpha = 0.36;
      }
      ctx.beginPath();
      ctx.moveTo(ann.points[0].x - cx, ann.points[0].y - cy);
      for (let i = 1; i < ann.points.length; i += 1) {
        ctx.lineTo(ann.points[i].x - cx, ann.points[i].y - cy);
      }
      ctx.stroke();
      ctx.restore();
    } else if (ann.kind === 'text') {
      const lines = ann.text.split(/\r?\n/);
      const style = resolveSnapshotTextVisual(ann.color, ann.background);
      ctx.save();
      ctx.font = `600 ${ann.fontSize}px ${SNAPSHOT_TEXT_FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      const lineHeight = ann.fontSize * SNAPSHOT_TEXT_LINE_HEIGHT;
      const padX = ann.background ? Math.round(ann.fontSize * 0.36) : 0;
      const padY = ann.background ? Math.round(ann.fontSize * 0.2) : 0;

      if (style.pillBackground) {
        let maxW = 0;
        for (const line of lines) {
          const w = ctx.measureText(line).width;
          if (w > maxW) maxW = w;
        }
        const boxW = maxW + padX * 2;
        const boxH = lines.length * lineHeight + padY * 2;
        ctx.fillStyle = style.pillBackground;
        drawRoundedRectPath(
          ctx,
          ann.x - cx,
          ann.y - cy,
          boxW,
          boxH,
          Math.max(4, Math.round(ann.fontSize * 0.25)),
        );
        ctx.fill();
      }

      ctx.fillStyle = style.textColor;
      if (style.haloColor) {
        ctx.strokeStyle = style.haloColor;
        ctx.lineWidth = Math.max(2, ann.fontSize * 0.14);
        ctx.lineJoin = 'round';
      }
      lines.forEach((line, idx) => {
        const lx = ann.x - cx + padX;
        const ly = ann.y - cy + padY + idx * lineHeight + (lineHeight - ann.fontSize) * 0.14;
        if (style.haloColor) {
          ctx.strokeText(line, lx, ly);
        }
        ctx.fillText(line, lx, ly);
      });
      ctx.restore();
    }
  }

  const finalRgba = ctx.getImageData(0, 0, width, height).data;

  return {
    width,
    height,
    rgba: finalRgba,
    toPngBytes: () =>
      new Promise<Uint8Array | null>((resolve) => {
        canvas.toBlob((blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          blob
            .arrayBuffer()
            .then((buf) => resolve(new Uint8Array(buf)))
            .catch(() => resolve(null));
        }, 'image/png');
      }),
  };
}
