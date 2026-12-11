import type { SnapshotElement, WatermarkElement } from '../model/elements';
import type { WatermarkSettings } from '../model/toolSettings';
import type { DrawingTool } from './types';

/**
 * Watermark: nothing is drawn with the pointer. While the tool has words to show, they are
 * tiled over the whole selection; its settings bar changes them.
 */
export const watermarkTool: DrawingTool = {
  id: 'watermark',
  cursor: 'default',
  begin: () => null,
  drag: (draft) => draft,
  keep: () => false,
};

export function findWatermark(elements: readonly SnapshotElement[]): WatermarkElement | undefined {
  return elements.find((el): el is WatermarkElement => el.kind === 'watermark');
}

/** Whether two lists of elements show the same watermark, or both none. */
export function sameWatermark(
  a: readonly SnapshotElement[],
  b: readonly SnapshotElement[],
): boolean {
  const first = findWatermark(a);
  const second = findWatermark(b);
  if (!first || !second) return first === second;
  return (
    first.text === second.text && first.color === second.color && first.opacity === second.opacity
  );
}

/**
 * The elements with the watermark brought in line with `settings`: added, changed, or taken
 * away when there are no words. Returns `elements` itself when nothing changes.
 */
export function applyWatermark(
  elements: SnapshotElement[],
  settings: WatermarkSettings,
  newId: () => string,
): SnapshotElement[] {
  const current = findWatermark(elements);
  if (settings.text.trim() === '') {
    return current ? elements.filter((el) => el !== current) : elements;
  }
  if (!current) return [...elements, { id: newId(), kind: 'watermark', ...settings }];
  if (
    current.text === settings.text &&
    current.color === settings.color &&
    current.opacity === settings.opacity
  ) {
    return elements;
  }
  return elements.map((el) => (el === current ? { ...current, ...settings } : el));
}
