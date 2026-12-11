import { boxFromPixels } from '../model/elements';
import { MIN_BOX_SIDE, type DrawingTool } from './types';

/** Rectangle: dragged corner to corner; Shift makes it a square. */
export const rectTool: DrawingTool = {
  id: 'rect',
  cursor: 'aim',
  begin: (start, settings, id) => ({
    id,
    kind: 'rect',
    ...boxFromPixels(start, start),
    ...settings.rect,
  }),
  drag: (draft, start, current, constrain) =>
    draft.kind === 'rect' ? { ...draft, ...boxFromPixels(start, current, constrain) } : draft,
  keep: (draft) => draft.kind === 'rect' && (draft.w >= MIN_BOX_SIDE || draft.h >= MIN_BOX_SIDE),
};
