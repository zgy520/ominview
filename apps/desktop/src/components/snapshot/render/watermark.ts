import type { WatermarkElement } from '../model/elements';
import type { PxPoint, PxRect } from '../model/geometry';
import { WATERMARK } from '../tokens';
import { browserMeasurer, TEXT_FONT_FAMILY, type TextMeasurer } from './text';

/** The copies of a watermark over an area. Lengths are image pixels. */
export interface WatermarkLayout {
  text: string;
  /** Size and weight of the letters, and the CSS `font` value made of them for a canvas. */
  fontPx: number;
  fontWeight: number;
  font: string;
  color: string;
  opacity: number;
  /** The copies are turned counterclockwise by this angle, in radians, around their middles. */
  angle: number;
  /** Where the text starts relative to the middle of a copy, before turning: left end, baseline. */
  startX: number;
  baselineY: number;
  /** The middles of the copies. */
  centers: PxPoint[];
}

/** The words of a watermark are bold. */
const FONT_WEIGHT = 700;

/**
 * Tiles the words of a watermark over `area`: rows of copies rising to the right. Every copy
 * sits at the bottom of a square as wide as the upright box around it; the first square starts
 * a fixed distance in from the area's top-left corner, and the boxes of neighboring copies
 * keep a fixed distance from each other. Copies that begin inside the area and reach beyond
 * it are included.
 */
export function watermarkLayout(
  el: WatermarkElement,
  area: PxRect,
  measurer: TextMeasurer = browserMeasurer,
): WatermarkLayout {
  const font = `${FONT_WEIGHT} ${WATERMARK.fontPx}px ${TEXT_FONT_FAMILY}`;
  const length = measurer.width(font, el.text);
  const metrics = measurer.metrics(font);
  const cos = Math.cos(WATERMARK.angle);
  const sin = Math.sin(WATERMARK.angle);
  // The upright box around one copy: the words, a line high, turned.
  const boxWidth = length * cos + WATERMARK.lineHeight * sin;
  const boxHeight = length * sin + WATERMARK.lineHeight * cos;
  const periodX = Math.round(boxWidth + WATERMARK.gap);
  const periodY = Math.round(boxHeight + WATERMARK.gap);

  const centers: PxPoint[] = [];
  const firstX = area.left + WATERMARK.marginX + boxWidth / 2;
  const firstY = area.top + WATERMARK.marginY + boxWidth - boxHeight / 2;
  for (let y = firstY; y - boxHeight / 2 < area.bottom; y += periodY) {
    for (let x = firstX; x - boxWidth / 2 < area.right; x += periodX) {
      centers.push({ x, y });
    }
  }
  return {
    text: el.text,
    fontPx: WATERMARK.fontPx,
    fontWeight: FONT_WEIGHT,
    font,
    color: el.color,
    opacity: el.opacity,
    angle: WATERMARK.angle,
    startX: -length / 2,
    baselineY: (metrics.ascent - metrics.descent) / 2,
    centers,
  };
}
