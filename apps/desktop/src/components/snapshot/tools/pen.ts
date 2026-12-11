import type { DrawingTool } from './types';

/** Points closer to the previous one than this are left out of a freehand line. */
const MIN_POINT_DISTANCE = 1.5;

/** Pen: a freehand line; with Shift a straight one from where the drag began. */
export const penTool: DrawingTool = {
  id: 'pen',
  cursor: 'aim',
  begin: (start, settings, id) => ({ id, kind: 'pen', points: [start], ...settings.pen }),
  drag: (draft, start, current, constrain) => {
    if (draft.kind !== 'pen') return draft;
    if (constrain) return { ...draft, points: [start, current] };
    const last = draft.points[draft.points.length - 1];
    if (last && Math.hypot(current.x - last.x, current.y - last.y) < MIN_POINT_DISTANCE) {
      return draft;
    }
    return { ...draft, points: [...draft.points, current] };
  },
  keep: (draft) => draft.kind === 'pen' && draft.points.length >= 2,
};
