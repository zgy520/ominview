export interface GlobalHotkeyStatus {
  shortcut: string;
  enabled: boolean;
  registered: boolean;
  conflict: boolean;
  supported: boolean;
}

/** `[left, top, right, bottom]` in physical pixels; right and bottom are exclusive. */
export type RectTuple = [number, number, number, number];

export interface ScrollProgress {
  state: 'running' | 'paused' | 'at_end' | 'full';
  manual: boolean;
  width: number;
  height: number;
  revision: number;
}

export interface SnapshotMonitorMeta {
  rect: RectTuple;
  /** Display scaling: 1 at 100 %, 1.5 at 150 %. */
  scale: number;
  primary: boolean;
}

/** A window or child window that was visible when the desktop was frozen. */
export interface SnapshotWindowMeta {
  r: RectTuple;
  /** Child windows in Z-order, front first; absent when there are none. */
  c?: SnapshotWindowMeta[];
}

/**
 * What the desktop shell reports about a frozen frame, in desktop coordinates: `origin` is
 * where the frame's top-left pixel lies, `windows` are the top-level windows, front first.
 */
export interface SnapshotCaptureMeta {
  origin: [number, number];
  monitors: SnapshotMonitorMeta[];
  cursor: [number, number];
  windows: SnapshotWindowMeta[];
}

/** A frozen desktop frame as it arrives from the shell. */
export interface SnapshotFramePayload {
  width: number;
  height: number;
  /** Top-down RGBA rows. */
  rgba: Uint8ClampedArray;
  /** `null` when the frame came without usable metadata. */
  meta: SnapshotCaptureMeta | null;
}

/** The entries of a pinned image's menu, in the user's language. */
export interface SnapshotPinMenuLabels {
  copy: string;
  saveAs: string;
  close: string;
  closeAll: string;
  restoreSize: string;
}

/**
 * Where a pinned image goes: `x`, `y` is the desktop pixel its top-left pixel lands on, so
 * that it lies exactly over what it was cut from. The shell has no dictionary of its own; the
 * words of the pin's menu travel with it.
 */
export interface SnapshotPinPlacement {
  x: number;
  y: number;
  labels: SnapshotPinMenuLabels;
}
