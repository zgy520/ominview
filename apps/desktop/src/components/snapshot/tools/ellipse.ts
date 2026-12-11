import { boxFromPixels } from '../model/elements';
import { MIN_BOX_SIDE, type DrawingTool } from './types';

/** Ellipse: inscribed in the dragged box; Shift makes it a circle. */
export const ellipseTool: DrawingTool = {
  id: 'ellipse',
  cursor: 'aim',
  begin: (start, settings, id) => ({
    id,
    kind: 'ellipse',
    ...boxFromPixels(start, start),
    ...settings.ellipse,
  }),
  drag: (draft, start, current, constrain) =>
    draft.kind === 'ellipse' ? { ...draft, ...boxFromPixels(start, current, constrain) } : draft,
  keep: (draft) =>
    draft.kind === 'ellipse' && (draft.w >= MIN_BOX_SIDE || draft.h >= MIN_BOX_SIDE),
};
