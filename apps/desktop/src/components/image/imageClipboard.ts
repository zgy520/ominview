import { normalizeRotation } from './imageGeometry';

const MAX_COPY_EDGE = 4096;

export interface RenderedRgbaImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/**
 * Renders an already-loaded HTMLImageElement or HTMLCanvasElement onto an offscreen
 * 2D canvas with the active rotation/flip state applied and returns raw RGBA pixels.
 */
export function renderImageElementToRgba(
  source: HTMLImageElement | HTMLCanvasElement,
  naturalWidth: number,
  naturalHeight: number,
  rotation: number,
  flipH: boolean,
  flipV: boolean,
): RenderedRgbaImage | null {
  let readyWidth = 0;
  let readyHeight = 0;
  if (typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement) {
    readyWidth = source.width;
    readyHeight = source.height;
  } else {
    const img = source as HTMLImageElement;
    if (!img.complete) return null;
    readyWidth = img.naturalWidth;
    readyHeight = img.naturalHeight;
  }
  if (readyWidth <= 0 || readyHeight <= 0) {
    return null;
  }
  const srcW = Math.max(1, naturalWidth || readyWidth);
  const srcH = Math.max(1, naturalHeight || readyHeight);
  const scale = Math.min(1, MAX_COPY_EDGE / Math.max(srcW, srcH));
  const drawW = Math.max(1, Math.round(srcW * scale));
  const drawH = Math.max(1, Math.round(srcH * scale));

  const rot = normalizeRotation(rotation);
  const swapped = rot === 90 || rot === 270;
  const outW = swapped ? drawH : drawW;
  const outH = swapped ? drawW : drawH;

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, outW, outH);
  return { width: outW, height: outH, rgba: imgData.data };
}
