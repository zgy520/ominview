import { constrainLine } from '../model/elements';
import { MIN_LINE_LENGTH, type DrawingTool } from './types';

/**
 * Arrow: from where the drag starts to where it ends, in the style chosen in the settings
 * (a plain line, a wavy line, an arrow or a bold arrow). Shift keeps it on a multiple of 45°.
 */
export const arrowTool: DrawingTool = {
  id: 'arrow',
  cursor: 'aim',
  begin: (start, settings, id) => ({
    id,
    kind: 'arrow',
    x1: start.x,
    y1: start.y,
    x2: start.x,
    y2: start.y,
    ...settings.arrow,
  }),
  drag: (draft, start, current, constrain) => {
    if (draft.kind !== 'arrow') return draft;
    const end = constrain ? constrainLine(start, current) : current;
    return { ...draft, x2: end.x, y2: end.y };
  },
  keep: (draft) =>
    draft.kind === 'arrow' &&
    Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) >= MIN_LINE_LENGTH,
};
