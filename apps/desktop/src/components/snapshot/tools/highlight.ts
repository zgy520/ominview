import { boxFromPixels } from '../model/elements';
import { MIN_BOX_SIDE, type DrawingTool } from './types';

/**
 * Highlight: a spotlight on the dragged box or the ellipse inside it; everything else in the
 * selection is darkened. Shift makes it a square or a circle.
 */
export const highlightTool: DrawingTool = {
  id: 'highlight',
  cursor: 'crosshair',
  begin: (start, settings, id) => ({
    id,
    kind: 'highlight',
    ...boxFromPixels(start, start),
    ...settings.highlight,
  }),
  drag: (draft, start, current, constrain) =>
    draft.kind === 'highlight' ? { ...draft, ...boxFromPixels(start, current, constrain) } : draft,
  keep: (draft) =>
    draft.kind === 'highlight' && draft.w >= MIN_BOX_SIDE && draft.h >= MIN_BOX_SIDE,
};
