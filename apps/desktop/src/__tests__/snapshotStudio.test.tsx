import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { EntitlementModal } from '../components/EntitlementModal';
import { SnapshotOverlayApp } from '../components/SnapshotOverlayApp';
import { SnapshotStudioOverlay } from '../components/SnapshotStudioOverlay';
import {
  applyMosaicToImageData,
  computeAutoTrimRect,
  type SnapshotCapture,
} from '../components/snapshotCanvas';
import { defaultManifest, initI18nWithManifest, loadDefaultDictionaries } from '../i18n';
import { engineClient } from '../services/engineClient';
import { useAppStore } from '../store/appStore';

function makeSolidWithContentBox(
  width: number,
  height: number,
  bg: [number, number, number],
  fg: [number, number, number],
  box: { x: number; y: number; w: number; h: number },
): SnapshotCapture {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inside =
        x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
      const [r, g, b] = inside ? fg : bg;
      const idx = (y * width + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
  return { width, height, rgba };
}

describe('Universal Snapshot Studio (Snipaste / WeChat style)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      tabs: [],
      activeDocId: null,
      recentFiles: [],
      lastError: null,
      zenMode: false,
      snapshotTriggerSeq: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('auto-trims margins cleanly on both light paper and dark theme captures', () => {
    const lightCap = makeSolidWithContentBox(
      200,
      200,
      [255, 255, 255],
      [25, 30, 40],
      { x: 60, y: 70, w: 50, h: 40 },
    );
    const lightTrimmed = computeAutoTrimRect(
      lightCap.rgba,
      lightCap.width,
      lightCap.height,
      { x: 20, y: 20, w: 160, h: 160 },
      4,
    );
    expect(lightTrimmed).toEqual({ x: 56, y: 66, w: 58, h: 48 });

    const darkCap = makeSolidWithContentBox(
      200,
      200,
      [18, 20, 26],
      [240, 244, 248],
      { x: 80, y: 50, w: 40, h: 60 },
    );
    const darkTrimmed = computeAutoTrimRect(
      darkCap.rgba,
      darkCap.width,
      darkCap.height,
      { x: 10, y: 10, w: 180, h: 180 },
      5,
    );
    expect(darkTrimmed).toEqual({ x: 75, y: 45, w: 50, h: 70 });
  });

  it('applies pixel-block mosaic averaging accurately inside target rect', () => {
    // 8x8 image: left half black (0), right half white (200)
    const w = 8;
    const h = 8;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4;
        const v = x < 4 ? 0 : 200;
        data[idx] = v;
        data[idx + 1] = v;
        data[idx + 2] = v;
        data[idx + 3] = 255;
      }
    }
    // Apply 8x8 mosaic across full 8x8 block -> every pixel averages to 100
    applyMosaicToImageData(data, w, h, { x: 0, y: 0, w: 8, h: 8 }, 8);
    expect(data[0]).toBe(100);
    expect(data[(7 * w + 7) * 4]).toBe(100);
  });

  it('supports drag-select, handle resize, arrow nudge, auto-trim, annotations, undo/redo, copy & save', async () => {
    const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
    const capture = makeSolidWithContentBox(
      1000,
      600,
      [250, 250, 250],
      [20, 20, 20],
      { x: 200, y: 150, w: 220, h: 140 },
    );

    const copySpy = vi.spyOn(engineClient, 'copySnapshotToClipboard').mockResolvedValue(true);
    const saveSpy = vi.spyOn(engineClient, 'saveSnapshotPng').mockResolvedValue(true);
    const onClose = vi.fn();
    const onCopied = vi.fn();
    const onSaved = vi.fn();

    render(
      <I18nextProvider i18n={i18n}>
        <SnapshotStudioOverlay
          capture={capture}
          onClose={onClose}
          onCopied={onCopied}
          onSaved={onSaved}
        />
      </I18nextProvider>,
    );

    const overlay = screen.getByTestId('snapshot-studio-overlay');
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 600,
      right: 1000,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // 1. Drag initial selection (100,100) -> (500,400): stays open, displays 400 x 300 px & toolbar
    await act(async () => {
      overlay.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
      );
      window.dispatchEvent(
        new MouseEvent('pointermove', { bubbles: true, clientX: 500, clientY: 400 }),
      );
      window.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, clientX: 500, clientY: 400 }),
      );
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('snapshot-size-badge')).toHaveTextContent('400 × 300 px');
    expect(screen.getByTestId('snapshot-toolbar')).toBeInTheDocument();

    // 2. Resize via SE handle: (500,400) -> (550,420) => 450 x 320 px
    const seHandle = screen.getByTestId('snapshot-handle-se');
    await act(async () => {
      seHandle.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 400 }),
      );
      window.dispatchEvent(
        new MouseEvent('pointermove', { bubbles: true, clientX: 550, clientY: 420 }),
      );
      window.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, clientX: 550, clientY: 420 }),
      );
    });
    expect(screen.getByTestId('snapshot-size-badge')).toHaveTextContent('450 × 320 px');

    // 3. Shift+ArrowRight nudges selection by 10px without changing dimensions
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
    expect(screen.getByTestId('snapshot-size-badge')).toHaveTextContent('450 × 320 px');

    // 4. Smart Auto-Trim snaps tightly around the 220x140 foreground content (+6px pad on each side)
    fireEvent.click(screen.getByTestId('snapshot-auto-trim'));
    expect(screen.getByTestId('snapshot-size-badge')).toHaveTextContent('232 × 152 px');

    // 5. Draw Rectangle annotation + Arrow annotation + Text annotation
    const selBox = screen.getByTestId('snapshot-selection-box');
    fireEvent.click(screen.getByTestId('snapshot-tool-rect'));
    await act(async () => {
      selBox.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 210, clientY: 160 }),
      );
      window.dispatchEvent(
        new MouseEvent('pointermove', { bubbles: true, clientX: 290, clientY: 220 }),
      );
      window.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, clientX: 290, clientY: 220 }),
      );
    });
    const svg = screen.getByTestId('snapshot-annotations-svg');
    expect(svg.querySelectorAll('rect').length).toBe(1);

    fireEvent.click(screen.getByTestId('snapshot-tool-arrow'));
    await act(async () => {
      selBox.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 220, clientY: 180 }),
      );
      window.dispatchEvent(
        new MouseEvent('pointermove', { bubbles: true, clientX: 310, clientY: 240 }),
      );
      window.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, clientX: 310, clientY: 240 }),
      );
    });
    expect(svg.querySelectorAll('polygon').length).toBe(1);

    // Inline WYSIWYG text annotation: clicking T arms text tool (I-beam) without dumping an unwanted box;
    // clicking inside selection drops an auto-focused transparent inline editor right at the click point.
    fireEvent.click(screen.getByTestId('snapshot-tool-text'));
    expect(screen.queryByTestId('snapshot-text-editor')).toBeNull();
    await act(async () => {
      selBox.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 230, clientY: 200 }),
      );
    });
    expect(await screen.findByTestId('snapshot-text-editor')).toBeInTheDocument();
    const textInput = await screen.findByTestId('snapshot-text-input');
    expect(document.activeElement).toBe(textInput);

    // Live style changes on toolbar preserve focus & update editor immediately
    fireEvent.click(screen.getByTestId('snapshot-text-bg-toggle'));
    expect(document.activeElement).toBe(textInput);

    // IME Enter / plain Enter do NOT prematurely commit; Ctrl+Enter commits cleanly into WYSIWYG text layer
    fireEvent.change(textInput, { target: { value: 'Key formula' } });
    fireEvent.keyDown(textInput, { key: 'Enter' });
    expect(screen.getByTestId('snapshot-text-editor')).toBeInTheDocument();
    fireEvent.keyDown(textInput, { key: 'Enter', ctrlKey: true });
    expect(screen.queryByTestId('snapshot-text-editor')).toBeNull();

    const textLayer = screen.getByTestId('snapshot-text-layer');
    expect(textLayer.textContent).toContain('Key formula');

    // Placed text is directly interactive: double-click re-edits in place, click + toolbar updates style, Delete removes
    const placedText = textLayer.querySelector('[data-testid^="snapshot-text-item-"]') as HTMLElement;
    expect(placedText).not.toBeNull();
    expect(placedText.getAttribute('data-bg')).toBe('true');

    fireEvent.doubleClick(placedText);
    const reEditInput = await screen.findByTestId('snapshot-text-input');
    fireEvent.change(reEditInput, { target: { value: 'Updated formula' } });
    // Clicking outside on selection box commits the edit cleanly
    await act(async () => {
      selBox.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 210, clientY: 160 }),
      );
    });
    expect(screen.queryByTestId('snapshot-text-editor')).toBeNull();
    expect(textLayer.textContent).toContain('Updated formula');

    // Selecting placed text + toggling pill off + Delete + Undo restores it
    const updatedEl = textLayer.querySelector('[data-testid^="snapshot-text-item-"]') as HTMLElement;
    await act(async () => {
      updatedEl.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 235, clientY: 205 }),
      );
      window.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, clientX: 235, clientY: 205 }),
      );
    });
    expect(updatedEl.getAttribute('data-selected')).toBe('true');
    fireEvent.click(screen.getByTestId('snapshot-text-bg-toggle'));
    expect(updatedEl.getAttribute('data-bg')).toBe('false');

    fireEvent.keyDown(window, { key: 'Delete' });
    expect(textLayer.querySelectorAll('[data-testid^="snapshot-text-item-"]').length).toBe(0);

    // 6. Undo restores deleted text, Redo removes it, Undo restores again for export
    fireEvent.click(screen.getByTestId('snapshot-undo'));
    expect(textLayer.querySelectorAll('[data-testid^="snapshot-text-item-"]').length).toBe(1);
    fireEvent.click(screen.getByTestId('snapshot-redo'));
    expect(textLayer.querySelectorAll('[data-testid^="snapshot-text-item-"]').length).toBe(0);
    fireEvent.click(screen.getByTestId('snapshot-undo'));
    expect(textLayer.querySelectorAll('[data-testid^="snapshot-text-item-"]').length).toBe(1);

    // 7. Save PNG invokes native saveSnapshotPng
    fireEvent.click(screen.getByTestId('snapshot-save'));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(onSaved).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    // 8. Copy & Done invokes native copySnapshotToClipboard with cropped 232x152 RGBA
    fireEvent.click(screen.getByTestId('snapshot-confirm'));
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith(232, 152, expect.any(Uint8ClampedArray));
      expect(onCopied).toHaveBeenCalledTimes(1);
    });
  });

  it('triggers top-level Snapshot Studio from Row 2 button and the default in-app shortcut', async () => {
    const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
    const mockCapture = makeSolidWithContentBox(
      800,
      500,
      [255, 255, 255],
      [0, 0, 0],
      { x: 100, y: 100, w: 120, h: 80 },
    );
    const capSpy = vi
      .spyOn(engineClient, 'captureWindowSnapshot')
      .mockResolvedValue(mockCapture);

    render(
      <I18nextProvider i18n={i18n}>
        <App />
      </I18nextProvider>,
    );

    // Click Row 2 universal snapshot button
    const snapshotBtn = await screen.findByTestId('shell-snapshot-btn');
    expect(snapshotBtn).toHaveAttribute('title', 'Capture & Annotate Snapshot (Alt+Shift+S)');
    fireEvent.click(snapshotBtn);
    expect(await screen.findByTestId('snapshot-studio-overlay')).toBeInTheDocument();
    expect(capSpy).toHaveBeenCalledTimes(1);

    // Escape closes overlay cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('snapshot-studio-overlay')).toBeNull();
    });

    // The former default is left to the apps that register it system-wide.
    fireEvent.keyDown(window, { key: 'A', ctrlKey: true, shiftKey: true });
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    expect(capSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('snapshot-studio-overlay')).toBeNull();

    // Alt+Shift+S re-opens Snapshot Studio from anywhere
    fireEvent.keyDown(window, { key: 'S', altKey: true, shiftKey: true });
    expect(await screen.findByTestId('snapshot-studio-overlay')).toBeInTheDocument();
    expect(capSpy).toHaveBeenCalledTimes(2);
  });

  it('follows the configured hotkey in the in-app shortcut, the button tooltip and the palette entry', async () => {
    const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
    const capSpy = vi
      .spyOn(engineClient, 'captureWindowSnapshot')
      .mockResolvedValue(
        makeSolidWithContentBox(400, 300, [255, 255, 255], [0, 0, 0], { x: 40, y: 40, w: 60, h: 40 }),
      );
    vi.spyOn(engineClient, 'getSnapshotHotkeyStatus').mockResolvedValue({
      shortcut: 'Ctrl+Alt+A',
      enabled: true,
      registered: false,
      conflict: false,
      supported: false,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <App />
      </I18nextProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('shell-snapshot-btn')).toHaveAttribute(
        'title',
        'Capture & Annotate Snapshot (Ctrl+Alt+A)',
      );
    });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByText('Capture & Annotate Snapshot (Ctrl+Alt+A)')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('command-palette')).toBeNull();
    });

    // The default no longer applies once another shortcut is configured.
    fireEvent.keyDown(window, { key: 'S', altKey: true, shiftKey: true });
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    expect(capSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    expect(await screen.findByTestId('snapshot-studio-overlay')).toBeInTheDocument();
    expect(capSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the default in-app shortcut while the system-wide hotkey is switched off', async () => {
    const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
    const capSpy = vi
      .spyOn(engineClient, 'captureWindowSnapshot')
      .mockResolvedValue(
        makeSolidWithContentBox(400, 300, [255, 255, 255], [0, 0, 0], { x: 40, y: 40, w: 60, h: 40 }),
      );
    const statusSpy = vi.spyOn(engineClient, 'getSnapshotHotkeyStatus').mockResolvedValue({
      shortcut: '',
      enabled: false,
      registered: false,
      conflict: false,
      supported: true,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <App />
      </I18nextProvider>,
    );

    await waitFor(() => {
      expect(statusSpy).toHaveBeenCalled();
    });
    expect(await screen.findByTestId('shell-snapshot-btn')).toHaveAttribute(
      'title',
      'Capture & Annotate Snapshot (Alt+Shift+S)',
    );
    fireEvent.keyDown(window, { key: 'S', altKey: true, shiftKey: true });
    expect(await screen.findByTestId('snapshot-studio-overlay')).toBeInTheDocument();
    expect(capSpy).toHaveBeenCalledTimes(1);
  });

  it('loads pending desktop frame in standalone SnapshotOverlayApp and manages global hotkey presets in Settings', async () => {
    const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
    const mockFrame = makeSolidWithContentBox(
      1280,
      720,
      [250, 250, 250],
      [20, 40, 80],
      { x: 100, y: 80, w: 300, h: 200 },
    );
    const takeSpy = vi
      .spyOn(engineClient, 'takePendingScreenSnapshot')
      .mockResolvedValue(mockFrame);
    const showSpy = vi
      .spyOn(engineClient, 'showSnapshotOverlay')
      .mockResolvedValue(undefined);
    const closeSpy = vi
      .spyOn(engineClient, 'closeSnapshotOverlay')
      .mockResolvedValue(undefined);
    vi.spyOn(engineClient, 'onScreenSnapshotReady').mockResolvedValue(() => {});

    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <SnapshotOverlayApp />
      </I18nextProvider>,
    );

    expect(showSpy).not.toHaveBeenCalled();
    expect(await screen.findByTestId('snapshot-studio-overlay')).toBeInTheDocument();
    expect(takeSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(showSpy).toHaveBeenCalledTimes(1);
    });

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    unmount();

    // Settings modal shows active/conflict state and dispatches hotkey rebinding
    const onChangeHotkey = vi.fn().mockResolvedValue(undefined);
    render(
      <I18nextProvider i18n={i18n}>
        <EntitlementModal
          open={true}
          onClose={vi.fn()}
          entitlement={{
            tier: 'free',
            offline_grace_active: false,
          }}
          adPrivacyConsent={true}
          onToggleAdPrivacy={vi.fn().mockResolvedValue(undefined)}
          onApplyToken={vi.fn().mockResolvedValue(undefined)}
          onClearToken={vi.fn().mockResolvedValue(undefined)}
          snapshotHotkey={{
            shortcut: 'Ctrl+Shift+A',
            enabled: true,
            registered: false,
            conflict: true,
            supported: true,
          }}
          onChangeSnapshotHotkey={onChangeHotkey}
        />
      </I18nextProvider>,
    );

    expect(screen.getByTestId('snapshot-hotkey-status')).toHaveTextContent(
      'Ctrl+Shift+A is already used by another app',
    );
    // The new default leads the presets; a previously saved shortcut stays selected and offered.
    const hotkeySelect = screen.getByTestId<HTMLSelectElement>('snapshot-hotkey-select');
    expect(Array.from(hotkeySelect.options, (option) => option.value)).toEqual([
      'Alt+Shift+S',
      'Ctrl+Shift+A',
      'Alt+A',
      'Ctrl+Alt+A',
      'Ctrl+Shift+S',
      'F1',
      'off',
    ]);
    expect(hotkeySelect.value).toBe('Ctrl+Shift+A');
    fireEvent.change(hotkeySelect, {
      target: { value: 'Alt+A' },
    });
    expect(onChangeHotkey).toHaveBeenCalledWith('Alt+A');
  });
});
