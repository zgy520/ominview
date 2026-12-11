import type { SnapshotElement, TextElement } from '../model/elements';
import type { PxRect } from '../model/geometry';
import { applyDimLayer, dimLayer } from './dim';
import { drawPaint, elementPaints, type PaintTarget } from './paths';
import { composeRaster, mosaicRegions, type RasterSource } from './raster';
import {
  browserMeasurer,
  TEXT_BOX_PADDING,
  textGeometry,
  textInkColor,
  textLines,
  type TextMeasurer,
} from './text';
import { watermarkLayout } from './watermark';

/** The finished picture: the selected part of the capture with everything drawn onto it. */
export interface CompositedSnapshot {
  width: number;
  height: number;
  /** Top-down RGBA rows. */
  rgba: Uint8ClampedArray;
  toPngBytes: () => Promise<Uint8Array | null>;
}

/** The part of a 2D canvas context that drawing the elements needs. */
export type ElementTarget = PaintTarget &
  Pick<
    CanvasRenderingContext2D,
    'font' | 'textBaseline' | 'fillText' | 'globalAlpha' | 'save' | 'restore' | 'translate' | 'rotate'
  >;

function drawText(ctx: ElementTarget, el: TextElement, measurer: TextMeasurer): void {
  const geometry = textGeometry(el.fontPt, measurer);
  ctx.font = geometry.font;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = textInkColor(el.color, el.fill);
  textLines(el.text).forEach((line, idx) => {
    ctx.fillText(line, el.x + TEXT_BOX_PADDING, el.y + geometry.baseline + idx * geometry.lineHeight);
  });
}

/**
 * Draws onto the picture what lies above it, in image coordinates: the elements back to front,
 * with the very shapes the screen shows, and over all of them the watermark, tiled over
 * `area`. Pixelation and the dark layer of the highlights are not drawn here; they are part
 * of the picture.
 */
export function drawElements(
  ctx: ElementTarget,
  elements: readonly SnapshotElement[],
  area: PxRect,
  measurer: TextMeasurer = browserMeasurer,
): void {
  for (const el of elements) {
    for (const paint of elementPaints(el)) drawPaint(ctx, paint);
    if (el.kind === 'text') drawText(ctx, el, measurer);
  }
  for (const el of elements) {
    if (el.kind !== 'watermark') continue;
    const layout = watermarkLayout(el, area, measurer);
    ctx.save();
    ctx.globalAlpha = layout.opacity;
    ctx.font = layout.font;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = layout.color;
    for (const center of layout.centers) {
      ctx.save();
      ctx.translate(center.x, center.y);
      ctx.rotate(-layout.angle);
      ctx.fillText(layout.text, layout.startX, layout.baselineY);
      ctx.restore();
    }
    ctx.restore();
  }
}

/** A stand-in where pictures cannot be encoded: the signature of a PNG file and nothing else. */
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Cuts `crop` out of the capture and draws the elements onto it. Without a canvas, as in a
 * test environment, the result holds the picture with its pixelation and highlights only.
 */
export function compositeSnapshot(
  frame: RasterSource,
  crop: PxRect,
  elements: readonly SnapshotElement[],
): CompositedSnapshot {
  const base = composeRaster(frame, mosaicRegions(elements), crop);
  const layer = dimLayer(elements);
  if (layer) applyDimLayer(base.rgba, base.rect, layer);
  const { width, height } = base;
  const fallback: CompositedSnapshot = {
    width,
    height,
    rgba: base.rgba,
    toPngBytes: async () => PNG_SIGNATURE,
  };
  if (width === 0 || height === 0 || typeof document === 'undefined') return fallback;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return fallback;

  const image = ctx.createImageData(width, height);
  image.data.set(base.rgba);
  ctx.putImageData(image, 0, 0);
  ctx.translate(-base.rect.left, -base.rect.top);
  drawElements(ctx, elements, base.rect);
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  return {
    width,
    height,
    rgba: ctx.getImageData(0, 0, width, height).data,
    toPngBytes: () =>
      new Promise<Uint8Array | null>((resolve) => {
        canvas.toBlob((blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          blob
            .arrayBuffer()
            .then((buffer) => resolve(new Uint8Array(buffer)))
            .catch(() => resolve(null));
        }, 'image/png');
      }),
  };
}
