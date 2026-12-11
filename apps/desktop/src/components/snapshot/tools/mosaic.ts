import { boxFromPixels, pointsBounds } from '../model/elements';
import { MOSAIC } from '../tokens';
import { MIN_BOX_SIDE, type DrawingTool } from './types';

/** Points closer to the previous one than this are left out of a smeared line. */
const MIN_POINT_DISTANCE = 2;

/**
 * Mosaic: pixelates the dragged box or, in smear mode, a line a few blocks wide along the
 * path of the pointer. A click in smear mode pixelates the spot under it.
 */
export const mosaicTool: DrawingTool = {
  id: 'mosaic',
  cursor: 'crosshair',
  begin: (start, settings, id) => {
    const { mode, block } = settings.mosaic;
    if (mode === 'box') return { id, kind: 'mosaic', ...boxFromPixels(start, start), block };
    return {
      id,
      kind: 'mosaic',
      x: start.x,
      y: start.y,
      w: 0,
      h: 0,
      block,
      stroke: { points: [start], width: Math.round(block * MOSAIC.brushBlocks) },
    };
  },
  drag: (draft, start, current, constrain) => {
    if (draft.kind !== 'mosaic') return draft;
    if (!draft.stroke) return { ...draft, ...boxFromPixels(start, current, constrain) };
    const { points } = draft.stroke;
    const last = points[points.length - 1];
    if (last && Math.hypot(current.x - last.x, current.y - last.y) < MIN_POINT_DISTANCE) {
      return draft;
    }
    const next = constrain ? [start, current] : [...points, current];
    return { ...draft, ...pointsBounds(next), stroke: { ...draft.stroke, points: next } };
  },
  keep: (draft) =>
    draft.kind === 'mosaic' &&
    (draft.stroke ? true : draft.w >= MIN_BOX_SIDE && draft.h >= MIN_BOX_SIDE),
};
