import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { GlobalHotkeyStatus } from '../types/snapshot';
import { DEFAULT_SNAPSHOT_SHORTCUT } from '../utils/shortcut';
import { decodeRgbaBinaryPayload, isTauriRuntime } from './transport';

export const snapshotClient = {
  async captureWindowSnapshot(): Promise<{
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
  } | null> {
    if (!isTauriRuntime()) return null;
    const raw = await invoke<ArrayBuffer | number[]>('capture_window_snapshot');
    return decodeRgbaBinaryPayload(raw);
  },

  async triggerSystemSnapshot(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    await invoke('trigger_system_snapshot');
    return true;
  },

  async takePendingScreenSnapshot(): Promise<{
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
  } | null> {
    if (!isTauriRuntime()) return null;
    const raw = await invoke<ArrayBuffer | number[]>('take_pending_screen_snapshot');
    return decodeRgbaBinaryPayload(raw);
  },

  async showSnapshotOverlay(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('show_snapshot_overlay');
  },

  async closeSnapshotOverlay(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('close_snapshot_overlay');
  },

  async onScreenSnapshotReady(handler: (seq: number) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<number>('omniview://screen-snapshot-ready', (event) => {
      handler(event.payload);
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
    return invoke<GlobalHotkeyStatus>('snapshot_hotkey_status');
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
    return invoke<GlobalHotkeyStatus>('snapshot_set_hotkey', { shortcut });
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
    await invoke('copy_snapshot_to_clipboard', payload);
    return true;
  },

  async saveSnapshotPng(pngBytes: Uint8Array): Promise<boolean | null> {
    if (!isTauriRuntime()) return null;
    return invoke<boolean>('save_snapshot_png', pngBytes);
  },
};
