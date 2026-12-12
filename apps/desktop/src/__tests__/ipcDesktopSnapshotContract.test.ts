import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { DESKTOP_SNAPSHOT_COMMANDS, SNAPSHOT_EVENTS } from '../generated/desktop/snapshot';
import { invokeDesktopCommand } from '../services/contractClient';
import { snapshotClient } from '../services/snapshotClient';
import type { ScrollProgress } from '../types/snapshot';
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
}

describe('desktop snapshot control, hotkey & scroll status commands through Rust sandbox bridge', () => {
  let bridge: RustContractBridge;
  const requests: Array<{ command: string; args: unknown }> = [];
  const inspectSnapshot = () => invoke<SnapshotInspection>('contract.inspect_snapshot');
  const takeEvents = () =>
    invoke<{ events: Array<{ channel: string; payload: unknown }> }>('contract.take_snapshot_events');

  beforeAll(async () => {
    bridge = await startRustContractBridge('desktop');
  }, 180_000);

  beforeEach(() => {
    mockIPC(
      (command, args) => {
        requests.push({ command, args });
        return bridge.request(command, args);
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
