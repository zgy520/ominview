import type { SnapshotCaptureMeta } from '../generated/desktop/snapshot';

export type {
  GlobalHotkeyStatus,
  ScrollPhase,
  ScrollProgress,
  SnapshotCaptureMeta,
  SnapshotMonitorMeta,
  SnapshotPinMenuLabels,
  SnapshotPinPlacement,
  SnapshotWindowMeta,
} from '../generated/desktop/snapshot';

/** `[left, top, right, bottom]` in physical pixels; right and bottom are exclusive. */
export type RectTuple = [number, number, number, number];

/** A frozen desktop frame as it arrives from the shell (zero-copy `rgba` view over the buffer). */
export interface SnapshotFramePayload {
  width: number;
  height: number;
  /** Top-down RGBA rows. */
  rgba: Uint8ClampedArray;
  /** `null` when the frame came without usable metadata. */
  meta: SnapshotCaptureMeta | null;
}
