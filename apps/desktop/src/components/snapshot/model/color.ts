import type { SnapshotFrame } from './frame';
import type { PxPoint } from './geometry';

export type Rgb = readonly [number, number, number];

export type ColorFormat = 'rgb' | 'hex';

/** The color of one pixel of the frozen frame, or `null` off the frame. */
export function pixelAt(frame: SnapshotFrame, point: PxPoint): Rgb | null {
  const { x, y } = point;
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return null;
  const idx = (y * frame.width + x) * 4;
  if (idx + 2 >= frame.rgba.length) return null;
  return [frame.rgba[idx], frame.rgba[idx + 1], frame.rgba[idx + 2]];
}

/** `255, 127, 0` or `#ff7f00`, the two forms the magnifier shows and copies. */
export function formatColor(color: Rgb, format: ColorFormat): string {
  if (format === 'rgb') return `${color[0]}, ${color[1]}, ${color[2]}`;
  return `#${color.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Whether a pixel counts as dark. The magnifier frames its zoom area in white over dark pixels
 * and in gray over light ones: pure red and pure green are dark, a mid blue is already light.
 */
export function isDarkPixel(color: Rgb): boolean {
  return (color[0] + color[1] + color[2]) / 3 < 128;
}
