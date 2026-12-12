import { type UnlistenFn } from '@tauri-apps/api/event';
import {
  DESKTOP_SNAPSHOT_BINARY_COMMANDS,
  DESKTOP_SNAPSHOT_COMMANDS,
  SNAPSHOT_EVENTS,
} from '../generated/desktop/snapshot';
import type {
  GlobalHotkeyStatus,
  RectTuple,
  ScrollProgress,
  SnapshotCaptureMeta,
  SnapshotFramePayload,
  SnapshotMonitorMeta,
  SnapshotPinPlacement,
  SnapshotWindowMeta,
} from '../types/snapshot';
import { DEFAULT_SNAPSHOT_SHORTCUT } from '../utils/shortcut';
import {
  invokeDesktopBinaryCommand,
  invokeDesktopCommand,
  listenDesktopEvent,
} from './contractClient';
import { isTauriRuntime } from './transport';

const FRAME_HEADER_BYTES = 8;
/** Deeper nesting than any real window hierarchy; guards the recursion against bad input. */
const MAX_WINDOW_DEPTH = 32;

function isNumberTuple(value: unknown, length: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

function parseWindows(value: unknown, depth: number): SnapshotWindowMeta[] {
  if (!Array.isArray(value) || depth > MAX_WINDOW_DEPTH) return [];
  const out: SnapshotWindowMeta[] = [];
  for (const item of value as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const { r, c } = item as { r?: unknown; c?: unknown };
    if (!isNumberTuple(r, 4)) continue;
    const children = parseWindows(c, depth + 1);
    out.push(children.length > 0 ? { r: r as RectTuple, c: children } : { r: r as RectTuple });
  }
  return out;
}

function parseCaptureMeta(json: string): SnapshotCaptureMeta | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const { origin, monitors, cursor, windows } = raw as Record<string, unknown>;
  if (!isNumberTuple(origin, 2) || !isNumberTuple(cursor, 2) || !Array.isArray(monitors)) {
    return null;
  }
  const parsedMonitors: SnapshotMonitorMeta[] = [];
  for (const item of monitors as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const { rect, scale, primary } = item as Record<string, unknown>;
    if (!isNumberTuple(rect, 4)) continue;
    parsedMonitors.push({
      rect: rect as RectTuple,
      scale: typeof scale === 'number' && scale > 0 ? scale : 1,
      primary: primary === true,
    });
  }
  return {
    origin: origin as [number, number],
    monitors: parsedMonitors,
    cursor: cursor as [number, number],
    windows: parseWindows(windows, 0),
  };
}

/**
 * Decodes a frozen frame: `[u32 width][u32 height][RGBA][metadata JSON]`, integers
 * little-endian. The pixels are a view into the received buffer, not a copy.
 */
export function decodeSnapshotFramePayload(
  raw: ArrayBuffer | Uint8Array | number[],
): SnapshotFramePayload | null {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.byteLength < FRAME_HEADER_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const pixelBytes = width * height * 4;
  if (width === 0 || height === 0 || bytes.byteLength < FRAME_HEADER_BYTES + pixelBytes) {
    return null;
  }
  const metaBytes = bytes.subarray(FRAME_HEADER_BYTES + pixelBytes);
  return {
    width,
    height,
    rgba: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + FRAME_HEADER_BYTES, pixelBytes),
    meta: metaBytes.byteLength > 0 ? parseCaptureMeta(new TextDecoder().decode(metaBytes)) : null,
  };
}

export const snapshotClient = {
  startScroll(rect: RectTuple, controls: RectTuple | null): Promise<ScrollProgress> {
    return invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.scrollStart, { rect, controls });
  },
  runScroll(running: boolean): Promise<ScrollProgress> {
    return invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.scrollRun, { running });
  },
  async scrollNotice(rect: RectTuple | null): Promise<void> {
    await invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.scrollNotice, { rect });
  },
  finishScroll(action: 'copy' | 'save' | 'cancel'): Promise<boolean> {
    return invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.scrollFinish, { action });
  },
  async scrollPreview(maxWidth: number, maxHeight: number) {
    const raw = await invokeDesktopBinaryCommand(DESKTOP_SNAPSHOT_BINARY_COMMANDS.scrollPreview, {
      maxWidth,
      maxHeight,
    });
    return decodeSnapshotFramePayload(raw);
  },
  async onScrollProgress(handler: (progress: ScrollProgress) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listenDesktopEvent(SNAPSHOT_EVENTS.scrollProgress, (payload) => handler(payload));
  },
  async triggerSystemSnapshot(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    await invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.triggerSystemSnapshot);
    return true;
  },

  async takePendingScreenSnapshot(): Promise<SnapshotFramePayload | null> {
    if (!isTauriRuntime()) return null;
    const raw = await invokeDesktopBinaryCommand(
      DESKTOP_SNAPSHOT_BINARY_COMMANDS.takePendingScreenSnapshot,
    );
    return decodeSnapshotFramePayload(raw);
  },

  /** Moves the mouse pointer by whole pixels while the overlay is open. */
  async nudgeSnapshotCursor(dx: number, dy: number): Promise<void> {
    if (!isTauriRuntime()) return;
    await invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.nudgeCursor, { dx, dy });
  },

  async showSnapshotOverlay(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.showSnapshotOverlay);
  },

  async closeSnapshotOverlay(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.closeSnapshotOverlay);
  },

  async onScreenSnapshotReady(handler: (seq: number) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listenDesktopEvent(SNAPSHOT_EVENTS.screenSnapshotReady, (seq) => {
      handler(seq);
    });
  },

  async getSnapshotHotkeyStatus(): Promise<GlobalHotkeyStatus> {
    if (!isTauriRuntime()) {
      return {
        shortcut: DEFAULT_SNAPSHOT_SHORTCUT,
        enabled: true,
        registered: false,
        conflict: false,
        supported: false,
      };
    }
    return invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.hotkeyStatus);
  },

  async setSnapshotHotkey(shortcut: string): Promise<GlobalHotkeyStatus> {
    if (!isTauriRuntime()) {
      const enabled = shortcut !== '' && shortcut.toLowerCase() !== 'off';
      return {
        shortcut: enabled ? shortcut : '',
        enabled,
        registered: false,
        conflict: false,
        supported: false,
      };
    }
    return invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.setHotkey, { shortcut });
  },

  async copySnapshotToClipboard(
    width: number,
    height: number,
    rgba: Uint8ClampedArray,
  ): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    const payload = new Uint8Array(8 + rgba.byteLength);
    const view = new DataView(payload.buffer);
    view.setUint32(0, width, true);
    view.setUint32(4, height, true);
    payload.set(rgba, 8);
    await invokeDesktopBinaryCommand(DESKTOP_SNAPSHOT_BINARY_COMMANDS.copyToClipboard, payload);
    return true;
  },

  async saveSnapshotPng(pngBytes: Uint8Array): Promise<boolean | null> {
    if (!isTauriRuntime()) return null;
    return invokeDesktopBinaryCommand(DESKTOP_SNAPSHOT_BINARY_COMMANDS.savePng, pngBytes);
  },

  /**
   * Pins a picture to the screen as a small window of its own. The request is the bitmap
   * followed by where it goes and what its menu says, as JSON; see `SnapshotPinPlacement`.
   */
  async pinSnapshot(
    width: number,
    height: number,
    rgba: Uint8ClampedArray,
    placement: SnapshotPinPlacement,
  ): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    const meta = new TextEncoder().encode(JSON.stringify(placement));
    const payload = new Uint8Array(FRAME_HEADER_BYTES + rgba.byteLength + meta.byteLength);
    const view = new DataView(payload.buffer);
    view.setUint32(0, width, true);
    view.setUint32(4, height, true);
    payload.set(rgba, FRAME_HEADER_BYTES);
    payload.set(meta, FRAME_HEADER_BYTES + rgba.byteLength);
    await invokeDesktopBinaryCommand(DESKTOP_SNAPSHOT_BINARY_COMMANDS.pinSnapshot, payload);
    return true;
  },
};
