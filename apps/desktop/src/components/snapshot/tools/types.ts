import type { SnapshotElement } from '../model/elements';
import type { PxPoint } from '../model/geometry';
import type { ToolId } from '../model/toolbar';
import type { ToolSettings } from '../model/toolSettings';

/**
 * `aim`: the cross hairs with a ring; `crosshair`, `text` and `default`: the system cursors of
 * that name.
 */
export type ToolCursor = 'aim' | 'crosshair' | 'text' | 'default';

/** How one tool turns a drag of the mouse into an element. Points are image pixels. */
export interface DrawingTool {
  id: ToolId;
  cursor: ToolCursor;
  /** The element a press at `start` begins; `null` when the tool does not draw by dragging. */
  begin(start: PxPoint, settings: ToolSettings, id: string): SnapshotElement | null;
  /** The element once the pointer has reached `current`. `constrain`: Shift is held. */
  drag(
    draft: SnapshotElement,
    start: PxPoint,
    current: PxPoint,
    constrain: boolean,
  ): SnapshotElement;
  /** Whether the finished drag left something worth keeping; a mere click does not. */
  keep(draft: SnapshotElement): boolean;
}

/** A box has to be dragged at least this large on one side to stay. */
export const MIN_BOX_SIDE = 4;
/** A line has to be at least this long to stay. */
export const MIN_LINE_LENGTH = 4;
