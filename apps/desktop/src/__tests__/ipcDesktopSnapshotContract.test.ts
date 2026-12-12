import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import {
  DESKTOP_SNAPSHOT_BINARY_COMMANDS,
  DESKTOP_SNAPSHOT_COMMANDS,
  SNAPSHOT_EVENTS,
} from '../generated/desktop/snapshot';
import { invokeDesktopBinaryCommand, invokeDesktopCommand } from '../services/contractClient';
import { snapshotClient } from '../services/snapshotClient';
import type { ScrollProgress, SnapshotPinPlacement } from '../types/snapshot';
import { DEFAULT_SNAPSHOT_SHORTCUT } from '../utils/shortcut';
import { startRustContractBridge, type RustContractBridge } from './support/rustContractBridge.mjs';

interface SnapshotInspection {
  overlay_active: boolean;
  overlay_visible: boolean;
  cursor: [number, number];
  seq: number;
  scroll_active: boolean;
  scroll_controls: [number, number, number, number] | null;
  scroll_notice: [number, number, number, number] | null;
  hotkey_pref: string | null;
  pending_snapshot_present: boolean;
  clipboard_bitmap: [number, number, number] | null;
  saved_png_len: number | null;
  pinned_snapshots: Array<{
    width: number;
    height: number;
    rgba_len: number;
    placement: SnapshotPinPlacement;
  }>;
}

describe('desktop snapshot control, hotkey & scroll status commands through Rust sandbox bridge', () => {
  let bridge: RustContractBridge;
  let lastBinaryBuffer: ArrayBuffer | null = null;
  let returnRawByteArray = false;
  const requests: Array<{ command: string; args: unknown }> = [];
  const inspectSnapshot = () => invoke<SnapshotInspection>('contract.inspect_snapshot');
  const takeEvents = () =>
    invoke<{ events: Array<{ channel: string; payload: unknown }> }>('contract.take_snapshot_events');

  beforeAll(async () => {
    bridge = await startRustContractBridge('desktop');
  }, 180_000);

  beforeEach(() => {
    lastBinaryBuffer = null;
    returnRawByteArray = false;
    mockIPC(
      async (command, args) => {
        requests.push({ command, args });
        const forwardArgs =
          args instanceof Uint8Array
            ? Array.from(args)
            : args instanceof ArrayBuffer
              ? Array.from(new Uint8Array(args))
              : args;
        const result = await bridge.request(command, forwardArgs);
        if (
          (command === DESKTOP_SNAPSHOT_BINARY_COMMANDS.takePendingScreenSnapshot ||
            command === DESKTOP_SNAPSHOT_BINARY_COMMANDS.scrollPreview) &&
          Array.isArray(result)
        ) {
          if (returnRawByteArray) {
            return result;
          }
          const buffer = Uint8Array.from(result as number[]).buffer;
          lastBinaryBuffer = buffer;
          return buffer;
        }
        return result;
      },
      { shouldMockEvents: true },
    );
    requests.length = 0;
  });

  afterEach(async () => {
    try {
      await bridge.request(DESKTOP_SNAPSHOT_COMMANDS.closeSnapshotOverlay, undefined);
      await bridge.request('contract.take_snapshot_events', undefined);
    } finally {
      clearMocks();
    }
  });

  afterAll(async () => {
    await bridge?.close();
  });

  it('controls overlay lifecycle, idempotency, cursor nudging caps, and multi-monitor bounds', async () => {
    await invoke('contract.set_snapshot_state', {
      cursor: [-1900, 20],
      bounds: [-1920, 0, 1920, 1080],
    });

    expect(await snapshotClient.triggerSystemSnapshot()).toBe(true);
    expect(requests.at(-1)?.command).toBe(DESKTOP_SNAPSHOT_COMMANDS.triggerSystemSnapshot);
    expect(await snapshotClient.showSnapshotOverlay()).toBeUndefined();

    // Idempotent once active and visible: does not emit another ready event.
    expect(await snapshotClient.triggerSystemSnapshot()).toBe(true);
    const { events } = await takeEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      channel: SNAPSHOT_EVENTS.screenSnapshotReady,
      payload: expect.any(Number),
    });

    // Step is capped at MAX_NUDGE=64 and clamped inside [-1920, 0, 1920, 1080].
    await snapshotClient.nudgeSnapshotCursor(-100, -50);
    expect((await inspectSnapshot()).cursor).toEqual([-1920, 0]);

    await snapshotClient.nudgeSnapshotCursor(12, 34);
    expect((await inspectSnapshot()).cursor).toEqual([-1908, 34]);

    await snapshotClient.closeSnapshotOverlay();
    expect(await inspectSnapshot()).toMatchObject({
      overlay_active: false,
      overlay_visible: false,
      scroll_active: false,
    });

    // Nudge while overlay is inactive is a safe no-op.
    await snapshotClient.nudgeSnapshotCursor(10, 10);
    expect((await inspectSnapshot()).cursor).toEqual([-1908, 34]);
  });

  it('reads, canonicalizes, disables, and persists global hotkey status with conflict handling', async () => {
    expect(await snapshotClient.getSnapshotHotkeyStatus()).toEqual({
      shortcut: DEFAULT_SNAPSHOT_SHORTCUT,
      enabled: true,
      registered: true,
      conflict: false,
      supported: true,
    });

    const canonical = await snapshotClient.setSnapshotHotkey('  ctrl + shift + a ');
    expect(canonical).toEqual({
      shortcut: 'Ctrl+Shift+A',
      enabled: true,
      registered: true,
      conflict: false,
      supported: true,
    });
    expect((await inspectSnapshot()).hotkey_pref).toBe('Ctrl+Shift+A');

    await invoke('contract.set_snapshot_state', { hotkeyConflict: true });
    expect(await snapshotClient.setSnapshotHotkey('F8')).toEqual({
      shortcut: 'F8',
      enabled: true,
      registered: false,
      conflict: true,
      supported: true,
    });
    await invoke('contract.set_snapshot_state', { hotkeyConflict: false });

    expect(await snapshotClient.setSnapshotHotkey('off')).toEqual({
      shortcut: '',
      enabled: false,
      registered: false,
      conflict: false,
      supported: true,
    });
    expect((await inspectSnapshot()).hotkey_pref).toBe('off');

    await expect(snapshotClient.setSnapshotHotkey('a')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
  });

  it('drives ScrollSession lifecycle, negative monitor rects, omitted/null controls, save cancel, and errors', async () => {
    await expect(
      snapshotClient.startScroll([0, 0, 200, 200], null),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

    await snapshotClient.triggerSystemSnapshot();
    await takeEvents();

    const omittedControls = await invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.scrollStart, {
      rect: [-1800, 100, -1480, 420],
    });
    expect(omittedControls).toEqual({
      state: 'paused',
      manual: false,
      width: 320,
      height: 0,
      revision: 0,
    });
    expect((await inspectSnapshot()).scroll_controls).toBeNull();

    const started = await snapshotClient.startScroll([-1800, 100, -1480, 420], [-1800, 430, -1500, 470]);
    expect(started.state).toBe('paused');
    expect((await inspectSnapshot()).scroll_controls).toEqual([-1800, 430, -1500, 470]);

    await snapshotClient.scrollNotice([-1790, 360, -1490, 410]);
    expect((await inspectSnapshot()).scroll_notice).toEqual([-1790, 360, -1490, 410]);
    await snapshotClient.scrollNotice(null);
    expect((await inspectSnapshot()).scroll_notice).toBeNull();

    const running = await snapshotClient.runScroll(true);
    expect(running.state).toBe('running');

    // Wait past SETTLE_MS (300ms) so ScrollSession's worker captures and emits progress.
    const progressEvents: Array<{ channel: string; payload: unknown }> = [];
    const deadline = Date.now() + 1500;
    while (progressEvents.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
      const { events } = await takeEvents();
      progressEvents.push(
        ...events.filter((e) => e.channel === SNAPSHOT_EVENTS.scrollProgress),
      );
    }
    expect(progressEvents.length).toBeGreaterThan(0);

    const paused = await snapshotClient.runScroll(false);
    expect(paused.state).toBe('paused');
    expect(paused.height).toBeGreaterThan(0);
    expect(paused.revision).toBeGreaterThan(0);

    await invoke('contract.set_snapshot_state', { scrollSaveCancel: true });
    expect(await snapshotClient.finishScroll('save')).toBe(false);
    expect((await inspectSnapshot()).scroll_active).toBe(true);

    expect(await snapshotClient.finishScroll('copy')).toBe(true);
    expect((await inspectSnapshot()).scroll_active).toBe(false);

    await expect(
      invokeDesktopCommand(DESKTOP_SNAPSHOT_COMMANDS.scrollFinish, { action: 'invalid' }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

    await snapshotClient.startScroll([0, 0, 200, 200], null);
    expect(await snapshotClient.finishScroll('cancel')).toBe(true);
    expect((await inspectSnapshot()).scroll_active).toBe(false);
  });

  it('subscribes to snapshot ready and scroll progress events and stops on unlisten', async () => {
    const seqs: number[] = [];
    const progresses: ScrollProgress[] = [];

    const u1 = await snapshotClient.onScreenSnapshotReady((seq) => seqs.push(seq));
    const u2 = await snapshotClient.onScrollProgress((p) => progresses.push(p));

    await snapshotClient.triggerSystemSnapshot();
    await snapshotClient.startScroll([0, 0, 120, 120], null);
    await snapshotClient.runScroll(true);

    const collected: Array<{ channel: string; payload: unknown }> = [];
    const deadline = Date.now() + 1500;
    while (
      !collected.some((e) => e.channel === SNAPSHOT_EVENTS.scrollProgress) &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 40));
      const { events } = await takeEvents();
      collected.push(...events);
    }
    await snapshotClient.runScroll(false);

    for (const evt of collected) {
      await emit(evt.channel, evt.payload);
    }

    expect(seqs).toHaveLength(1);
    expect(progresses.length).toBeGreaterThan(0);
    expect(progresses[0]).toMatchObject({
      width: 120,
      manual: false,
      height: expect.any(Number),
      revision: expect.any(Number),
    });

    u1();
    u2();
    const countBefore = progresses.length;
    await emit(SNAPSHOT_EVENTS.screenSnapshotReady, 999);
    await emit(SNAPSHOT_EVENTS.scrollProgress, progresses[0]);
    expect(seqs).toHaveLength(1);
    expect(progresses).toHaveLength(countBefore);
  });

  it('transfers zero-copy frozen frames, metadata trees, scroll preview bytes, clipboard, PNG save, and pins (M11)', async () => {
    await invoke('contract.set_snapshot_state', {
      cursor: [-100, 50],
      bounds: [-1920, 0, 1920, 1080],
    });
    await snapshotClient.triggerSystemSnapshot();
    expect((await inspectSnapshot()).pending_snapshot_present).toBe(true);

    const frame = await snapshotClient.takePendingScreenSnapshot();
    expect(frame).not.toBeNull();
    expect(frame!.width).toBe(4);
    expect(frame!.height).toBe(3);
    expect(frame!.rgba.length).toBe(48);
    // Pixels must be a direct zero-copy view into the received IPC ArrayBuffer.
    expect(frame!.rgba.buffer).toBe(lastBinaryBuffer);
    expect(frame!.rgba.byteOffset).toBe(8);
    expect(frame!.meta).toEqual({
      origin: [-1920, 0],
      cursor: [-100, 50],
      monitors: [
        { rect: [-1920, 0, 0, 1080], scale: 1.5, primary: false },
        { rect: [0, 0, 1920, 1080], scale: 1, primary: true },
      ],
      windows: [
        { rect: [-1800, 40, -100, 900], c: [{ rect: [-1780, 80, -200, 300] }] },
        { rect: [100, 100, 900, 700] },
      ].map((w) =>
        'c' in w && w.c
          ? { r: w.rect, c: w.c.map((child) => ({ r: child.rect })) }
          : { r: w.rect },
      ),
    });

    // One-shot consumption: second read returns empty bytes -> null.
    expect((await inspectSnapshot()).pending_snapshot_present).toBe(false);
    expect(await snapshotClient.takePendingScreenSnapshot()).toBeNull();

    // Compatibility fallback when WebView delivers number[] instead of ArrayBuffer.
    await snapshotClient.closeSnapshotOverlay();
    returnRawByteArray = true;
    await snapshotClient.triggerSystemSnapshot();
    const compatFrame = await snapshotClient.takePendingScreenSnapshot();
    expect(compatFrame?.width).toBe(4);
    expect(compatFrame?.meta?.origin).toEqual([-1920, 0]);
    returnRawByteArray = false;

    // Scroll preview binary bytes + camelCase args.
    await expect(snapshotClient.scrollPreview(200, 400)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    await snapshotClient.startScroll([0, 0, 160, 120], null);
    expect(await snapshotClient.scrollPreview(160, 400)).toBeNull();
    await snapshotClient.runScroll(true);
    const previewDeadline = Date.now() + 1500;
    let preview = null;
    while (!preview && Date.now() < previewDeadline) {
      await new Promise((r) => setTimeout(r, 40));
      preview = await snapshotClient.scrollPreview(160, 400);
    }
    expect(preview).not.toBeNull();
    expect(preview!.width).toBe(160);
    expect(preview!.height).toBeGreaterThan(0);
    expect(preview!.meta).toBeNull();
    expect(preview!.rgba.buffer).toBe(lastBinaryBuffer);

    // Clipboard copy + strict trailing-byte / truncation rejection.
    const rgba2x2 = new Uint8ClampedArray([
      10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255,
    ]);
    expect(await snapshotClient.copySnapshotToClipboard(2, 2, rgba2x2)).toBe(true);
    expect((await inspectSnapshot()).clipboard_bitmap).toEqual([2, 2, 16]);

    const withTrailing = new Uint8Array(8 + rgba2x2.byteLength + 1);
    new DataView(withTrailing.buffer).setUint32(0, 2, true);
    new DataView(withTrailing.buffer).setUint32(4, 2, true);
    withTrailing.set(rgba2x2, 8);
    await expect(
      invokeDesktopBinaryCommand(DESKTOP_SNAPSHOT_BINARY_COMMANDS.copyToClipboard, withTrailing),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    await expect(
      invokeDesktopBinaryCommand(
        DESKTOP_SNAPSHOT_BINARY_COMMANDS.copyToClipboard,
        new Uint8Array([2, 0, 0, 0]),
      ),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

    // PNG magic check & save cancel handling.
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    expect(await snapshotClient.saveSnapshotPng(pngBytes)).toBe(true);
    expect((await inspectSnapshot()).saved_png_len).toBe(pngBytes.length);

    await invoke('contract.set_snapshot_state', { pngSaveCancel: true });
    expect(await snapshotClient.saveSnapshotPng(pngBytes)).toBe(false);
    await expect(
      snapshotClient.saveSnapshotPng(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

    // Pin snapshot: [u32 w][u32 h][RGBA][JSON placement] + bad metadata rejection.
    const placement: SnapshotPinPlacement = {
      x: -420,
      y: 88,
      labels: {
        copy: 'Copy',
        saveAs: 'Save As...',
        close: 'Close',
        closeAll: 'Close All',
        restoreSize: 'Restore 100%',
      },
    };
    expect(await snapshotClient.pinSnapshot(2, 2, rgba2x2, placement)).toBe(true);
    expect((await inspectSnapshot()).pinned_snapshots).toEqual([
      { width: 2, height: 2, rgba_len: 16, placement },
    ]);

    const badPinMeta = new TextEncoder().encode('{"x":0');
    const badPinPayload = new Uint8Array(8 + rgba2x2.byteLength + badPinMeta.byteLength);
    new DataView(badPinPayload.buffer).setUint32(0, 2, true);
    new DataView(badPinPayload.buffer).setUint32(4, 2, true);
    badPinPayload.set(rgba2x2, 8);
    badPinPayload.set(badPinMeta, 8 + rgba2x2.byteLength);
    await expect(
      invokeDesktopBinaryCommand(DESKTOP_SNAPSHOT_BINARY_COMMANDS.pinSnapshot, badPinPayload),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('falls back safely outside Tauri runtime', async () => {
    clearMocks();
    const win = window as unknown as { __TAURI_INTERNALS__?: unknown };
    const prevTauri = win.__TAURI_INTERNALS__;
    delete win.__TAURI_INTERNALS__;
    try {
      expect(await snapshotClient.triggerSystemSnapshot()).toBe(false);
      await expect(snapshotClient.nudgeSnapshotCursor(1, 2)).resolves.toBeUndefined();
      await expect(snapshotClient.showSnapshotOverlay()).resolves.toBeUndefined();
      await expect(snapshotClient.closeSnapshotOverlay()).resolves.toBeUndefined();

      expect(await snapshotClient.getSnapshotHotkeyStatus()).toEqual({
        shortcut: DEFAULT_SNAPSHOT_SHORTCUT,
        enabled: true,
        registered: false,
        conflict: false,
        supported: false,
      });
      expect(await snapshotClient.setSnapshotHotkey('off')).toEqual({
        shortcut: '',
        enabled: false,
        registered: false,
        conflict: false,
        supported: false,
      });
      expect(await snapshotClient.setSnapshotHotkey('Ctrl+Alt+S')).toEqual({
        shortcut: 'Ctrl+Alt+S',
        enabled: true,
        registered: false,
        conflict: false,
        supported: false,
      });

      const rgba = new Uint8ClampedArray([1, 2, 3, 4]);
      expect(await snapshotClient.takePendingScreenSnapshot()).toBeNull();
      expect(await snapshotClient.copySnapshotToClipboard(1, 1, rgba)).toBe(false);
      expect(await snapshotClient.saveSnapshotPng(new Uint8Array([137, 80, 78, 71, 0, 0, 0, 0]))).toBeNull();
      expect(
        await snapshotClient.pinSnapshot(1, 1, rgba, {
          x: 0,
          y: 0,
          labels: { copy: 'c', saveAs: 's', close: 'x', closeAll: 'a', restoreSize: 'r' },
        }),
      ).toBe(false);

      const u1 = await snapshotClient.onScreenSnapshotReady(() => {});
      const u2 = await snapshotClient.onScrollProgress(() => {});
      expect(() => {
        u1();
        u2();
      }).not.toThrow();
    } finally {
      if (prevTauri !== undefined) {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
    }
  });
});
