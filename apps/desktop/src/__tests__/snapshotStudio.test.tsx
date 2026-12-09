import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { EntitlementModal } from '../components/EntitlementModal';
import type { SnapshotFrame, StageWindow } from '../components/snapshot/model/frame';
import { SnapshotOverlayApp } from '../components/snapshot/SnapshotOverlayApp';
import { SnapshotStudio } from '../components/snapshot/SnapshotStudio';
import {
  applyMosaicToImageData,
  computeAutoTrimRect,
  type SnapshotCapture,
} from '../components/snapshot/snapshotCanvas';
import { defaultManifest, initI18nWithManifest, loadDefaultDictionaries } from '../i18n';
import { engineClient } from '../services/engineClient';
import { useAppStore } from '../store/appStore';

type Color = [number, number, number];

function makeSolidWithContentBox(
  width: number,
  height: number,
  bg: Color,
  fg: Color,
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

/** One 1000x600 monitor at 100 % with a dark 220x140 block on a light background. */
function singleMonitorFrame(): SnapshotFrame {
  const capture = makeSolidWithContentBox(1000, 600, [250, 250, 250], [20, 20, 20], {
    x: 200,
    y: 150,
    w: 220,
    h: 140,
  });
  return {
    ...capture,
    origin: { x: 0, y: 0 },
    monitors: [{ rect: { left: 0, top: 0, right: 1000, bottom: 600 }, scale: 1, primary: true }],
    windows: [],
    cursor: null,
  };
}

const WINDOW_A: StageWindow = {
  rect: { left: 700, top: 100, right: 1100, bottom: 420 },
  children: [
    { rect: { left: 760, top: 200, right: 880, bottom: 260 }, children: [] },
    { rect: { left: 900, top: 180, right: 1090, bottom: 400 }, children: [] },
  ],
};

/**
 * A 600x400 monitor at 150 % to the left of an 800x600 monitor at 100 %; the left one is not
 * the primary monitor, so the desktop starts at x = -600. One window with two child windows
 * lies on the right monitor, in front of the desktop. The pixel at stage (650, 50) is orange.
 */
function dualMonitorFrame(): SnapshotFrame {
  const capture = makeSolidWithContentBox(1400, 600, [255, 255, 255], [255, 127, 0], {
    x: 650,
    y: 50,
    w: 1,
    h: 1,
  });
  return {
    ...capture,
    origin: { x: -600, y: 0 },
    monitors: [
      { rect: { left: 0, top: 0, right: 600, bottom: 400 }, scale: 1.5, primary: false },
      { rect: { left: 600, top: 0, right: 1400, bottom: 600 }, scale: 1, primary: true },
    ],
    windows: [WINDOW_A, { rect: { left: 0, top: 0, right: 1400, bottom: 600 }, children: [] }],
    cursor: { x: 650, y: 300 },
  };
}

async function pointer(
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  target: EventTarget,
  x: number,
  y: number,
  init: MouseEventInit = {},
) {
  await act(async () => {
    target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, ...init }),
    );
  });
}

async function drag(
  from: EventTarget,
  start: [number, number],
  end: [number, number],
  init: MouseEventInit = {},
) {
  await pointer('pointerdown', from, start[0], start[1], init);
  await pointer('pointermove', window, end[0], end[1], init);
  await pointer('pointerup', window, end[0], end[1], init);
}

function fieldText(testId: string): string {
  const el = screen.getByTestId(testId);
  return el instanceof HTMLInputElement ? el.value : (el.textContent ?? '');
}

/** The size the label shows, as `width x height`. */
function shownSize(): string {
  return `${fieldText('snapshot-size-width')} x ${fieldText('snapshot-size-height')}`;
}

/** The outlined rectangle in stage pixels, read back from the border drawn around it. */
function outlinedRect(): [number, number, number, number] {
  const style = screen.getByTestId('snapshot-selection-border').style;
  const left = Number.parseFloat(style.left) + 2;
  const top = Number.parseFloat(style.top) + 2;
  return [
    left,
    top,
    left + Number.parseFloat(style.width) - 4,
    top + Number.parseFloat(style.height) - 4,
  ];
}

function widgetBox(testId: string): { left: number; top: number; scale: string | null } {
  const el = screen.getByTestId(testId);
  return {
    left: Number.parseFloat(el.style.left),
    top: Number.parseFloat(el.style.top),
    scale: el.getAttribute('data-scale'),
  };
}

/** Top-left pixel of a handle's dot: 10 px wide in the middle of its 16 px pointer target. */
function handleDot(handle: string): [number, number] {
  const style = screen.getByTestId(`snapshot-handle-${handle}`).style;
  return [Number.parseFloat(style.left) + 3, Number.parseFloat(style.top) + 3];
}

async function renderStudio(frame: SnapshotFrame) {
  const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
  const handlers = { onClose: vi.fn(), onCopied: vi.fn(), onSaved: vi.fn(), onError: vi.fn() };
  render(
    <I18nextProvider i18n={i18n}>
      <SnapshotStudio frame={frame} {...handlers} />
    </I18nextProvider>,
  );
  return { overlay: screen.getByTestId('snapshot-studio-overlay'), ...handlers };
}

describe('Snapshot capture UI', () => {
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
    const lightCap = makeSolidWithContentBox(200, 200, [255, 255, 255], [25, 30, 40], {
      x: 60,
      y: 70,
      w: 50,
      h: 40,
    });
    const lightTrimmed = computeAutoTrimRect(
      lightCap.rgba,
      lightCap.width,
      lightCap.height,
      { x: 20, y: 20, w: 160, h: 160 },
      4,
    );
    expect(lightTrimmed).toEqual({ x: 56, y: 66, w: 58, h: 48 });

    const darkCap = makeSolidWithContentBox(200, 200, [18, 20, 26], [240, 244, 248], {
      x: 80,
      y: 50,
      w: 40,
      h: 60,
    });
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

  it('offers the window, the control or the monitor under the pointer and dims the rest', async () => {
    await renderStudio(dualMonitorFrame());

    // Opens with the pointer over the bare desktop of the right monitor: the whole monitor.
    expect(screen.getByTestId('snapshot-studio-overlay')).toHaveAttribute('data-phase', 'framing');
    expect(outlinedRect()).toEqual([600, 0, 1400, 600]);
    expect(shownSize()).toBe('800 x 600');
    // A rectangle touching the top of its monitor carries the label inside, 6 px in.
    expect(widgetBox('snapshot-size-label')).toEqual({ left: 606, top: 6, scale: '1' });
    expect(screen.getByTestId('snapshot-handle-se')).toBeInTheDocument();

    // Over the window, outside its child windows: the window, label 6 px above it.
    await pointer('pointermove', window, 710, 110);
    expect(outlinedRect()).toEqual([700, 100, 1100, 420]);
    expect(shownSize()).toBe('400 x 320');
    expect(widgetBox('snapshot-size-label')).toEqual({ left: 700, top: 68, scale: '1' });
    // Everything around it is dimmed, the window itself is not.
    expect(screen.getByTestId('snapshot-dim-top').style.height).toBe('100px');
    expect(screen.getByTestId('snapshot-dim-left').style.width).toBe('700px');
    expect(screen.getByTestId('snapshot-dim-right').style.left).toBe('1100px');
    expect(screen.getByTestId('snapshot-dim-bottom').style.top).toBe('420px');
    expect(screen.getByTestId('snapshot-dim-top').style.backgroundColor).toBe('rgba(0, 0, 0, 0.5)');
    // The border is 2 px, outside the window's pixels.
    const border = screen.getByTestId('snapshot-selection-border').style;
    expect(border.border).toContain('2px solid');
    expect([border.left, border.top, border.width, border.height]).toEqual([
      '698px',
      '98px',
      '404px',
      '324px',
    ]);

    // A small child control is outlined without handles; a larger one gets them.
    await pointer('pointermove', window, 770, 210);
    expect(outlinedRect()).toEqual([760, 200, 880, 260]);
    expect(shownSize()).toBe('120 x 60');
    expect(screen.queryByTestId('snapshot-handle-se')).toBeNull();
    await pointer('pointermove', window, 910, 190);
    expect(outlinedRect()).toEqual([900, 180, 1090, 400]);
    expect(screen.getByTestId('snapshot-handle-se')).toBeInTheDocument();
    // A handle is a 10 px dot around the corner of the pixel it stands for: the left and top
    // ones straddle the edge, the right and bottom ones sit one pixel further in.
    expect(handleDot('nw')).toEqual([895, 175]);
    expect(handleDot('n')).toEqual([989, 175]);
    expect(handleDot('se')).toEqual([1084, 394]);

    // On the 150 % monitor the label is 1.5 times as large; border and handles stay as they are.
    await pointer('pointermove', window, 100, 100);
    expect(outlinedRect()).toEqual([0, 0, 600, 400]);
    expect(widgetBox('snapshot-size-label')).toEqual({ left: 9, top: 9, scale: '1.5' });
    expect(screen.getByTestId('snapshot-selection-border').style.border).toContain('2px solid');
    expect(screen.getByTestId('snapshot-handle-se').style.width).toBe('16px');
  });

  it('shows the magnifier with position and color, toggled by Alt, Shift and C', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      const { overlay } = await renderStudio(dualMonitorFrame());

      // 20 px below and right of the pointer; the position is in desktop coordinates.
      await pointer('pointermove', window, 650, 50);
      expect(widgetBox('snapshot-magnifier')).toEqual({ left: 670, top: 70, scale: '1' });
      expect(screen.getByTestId('snapshot-magnifier-position')).toHaveTextContent(
        'Position: 50, 50',
      );
      expect(screen.getByTestId('snapshot-magnifier-color')).toHaveTextContent('255, 127, 0');
      expect(screen.getByTestId('snapshot-magnifier-swatch').style.backgroundColor).toBe(
        'rgb(255, 127, 0)',
      );
      expect(screen.getByTestId('snapshot-magnifier-frame')).toHaveAttribute('data-tone', 'dark');

      // Shift switches to HEX and back; a held key does not flip it again.
      fireEvent.keyDown(window, { key: 'Shift' });
      expect(screen.getByTestId('snapshot-magnifier-color')).toHaveTextContent('#ff7f00');
      fireEvent.keyDown(window, { key: 'Shift', repeat: true });
      expect(screen.getByTestId('snapshot-magnifier-color')).toHaveTextContent('#ff7f00');

      // C copies the value in the shown format and says so.
      expect(screen.getByTestId('snapshot-magnifier-copy')).toHaveTextContent(
        'Press C to copy color',
      );
      fireEvent.keyDown(window, { key: 'c' });
      expect(writeText).toHaveBeenCalledWith('#ff7f00');
      expect(await screen.findByText('Copied #ff7f00')).toBeInTheDocument();
      fireEvent.keyDown(window, { key: 'Shift' });
      expect(screen.getByTestId('snapshot-magnifier-color')).toHaveTextContent('255, 127, 0');

      // A light pixel gets the gray frame.
      await pointer('pointermove', window, 651, 50);
      expect(screen.getByTestId('snapshot-magnifier-color')).toHaveTextContent('255, 255, 255');
      expect(screen.getByTestId('snapshot-magnifier-frame')).toHaveAttribute('data-tone', 'light');

      // At the right and bottom edges it flips to the other side of the pointer.
      await pointer('pointermove', window, 1390, 590);
      expect(widgetBox('snapshot-magnifier')).toEqual({ left: 1210, top: 340, scale: '1' });
      // On the 150 % monitor: 1.5 times as large and 30 px away.
      await pointer('pointermove', window, 100, 20);
      expect(widgetBox('snapshot-magnifier')).toEqual({ left: 130, top: 50, scale: '1.5' });

      // Alt hides and shows it.
      fireEvent.keyDown(window, { key: 'Alt' });
      expect(screen.queryByTestId('snapshot-magnifier')).toBeNull();
      fireEvent.keyDown(window, { key: 'Alt', repeat: true });
      expect(screen.queryByTestId('snapshot-magnifier')).toBeNull();
      fireEvent.keyDown(window, { key: 'Alt' });
      expect(screen.getByTestId('snapshot-magnifier')).toBeInTheDocument();

      // It follows a drag and leaves once the selection stands.
      await pointer('pointerdown', overlay, 700, 200);
      await pointer('pointermove', window, 800, 300);
      expect(overlay).toHaveAttribute('data-phase', 'selecting');
      expect(widgetBox('snapshot-magnifier')).toEqual({ left: 820, top: 320, scale: '1' });
      await pointer('pointerup', window, 800, 300);
      expect(overlay).toHaveAttribute('data-phase', 'selected');
      expect(screen.queryByTestId('snapshot-magnifier')).toBeNull();
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    }
  });

  it('takes the detected window on a click and leaves on right-click or Esc while aiming', async () => {
    const { overlay, onClose } = await renderStudio(dualMonitorFrame());

    // Right-click and Esc back out while nothing is selected.
    await pointer('pointerdown', overlay, 710, 110, { button: 2 });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);

    // A click that does not travel takes the window under the pointer.
    await pointer('pointermove', window, 710, 110);
    await pointer('pointerdown', overlay, 710, 110);
    await pointer('pointermove', window, 711, 111);
    expect(overlay).toHaveAttribute('data-phase', 'framing');
    await pointer('pointerup', window, 711, 111);
    expect(overlay).toHaveAttribute('data-phase', 'selected');
    expect(outlinedRect()).toEqual([700, 100, 1100, 420]);
    expect(screen.getByTestId('snapshot-toolbar')).toBeInTheDocument();
    // The numbers of the label can now be edited.
    expect(screen.getByTestId('snapshot-size-width')).toBeInstanceOf(HTMLInputElement);

    // With a selection, right-click no longer leaves; Esc still does, in one press.
    await pointer('pointerdown', overlay, 300, 300, { button: 2 });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('drags, squares, moves, resizes, nudges and types the selection', async () => {
    const { overlay, onClose } = await renderStudio(singleMonitorFrame());

    // Both end pixels belong to the selection: 100..499 is 400 wide.
    await drag(overlay, [100, 100], [499, 399]);
    expect(outlinedRect()).toEqual([100, 100, 500, 400]);
    expect(shownSize()).toBe('400 x 300');
    expect(widgetBox('snapshot-size-label')).toEqual({ left: 100, top: 68, scale: '1' });

    // Dragging elsewhere starts over; with Shift the longer side makes a square.
    await drag(overlay, [600, 100], [700, 150], { shiftKey: true });
    expect(outlinedRect()).toEqual([600, 100, 701, 201]);
    expect(shownSize()).toBe('101 x 101');

    // Pressing inside moves it, without changing its size.
    await drag(screen.getByTestId('snapshot-selection-box'), [650, 150], [660, 155]);
    expect(outlinedRect()).toEqual([610, 105, 711, 206]);

    // A handle drags its corner; the grab point within the handle is kept.
    await drag(screen.getByTestId('snapshot-handle-se'), [711, 206], [761, 226]);
    expect(outlinedRect()).toEqual([610, 105, 761, 226]);
    await drag(screen.getByTestId('snapshot-handle-w'), [609, 165], [599, 400]);
    expect(outlinedRect()).toEqual([600, 105, 761, 226]);

    // Arrow keys move it by one pixel, by ten with Shift.
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(outlinedRect()).toEqual([599, 106, 760, 227]);
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
    expect(outlinedRect()).toEqual([609, 106, 770, 227]);
    expect(shownSize()).toBe('161 x 121');

    // A typed size applies with Enter, from the top-left corner.
    const widthInput = screen.getByTestId('snapshot-size-width') as HTMLInputElement;
    fireEvent.focus(widthInput);
    fireEvent.change(widthInput, { target: { value: '25x0' } });
    expect(widthInput.value).toBe('250');
    fireEvent.keyDown(widthInput, { key: 'Enter' });
    expect(outlinedRect()).toEqual([609, 106, 859, 227]);

    // Esc inside the label drops the edit and does not leave the capture.
    const heightInput = screen.getByTestId('snapshot-size-height') as HTMLInputElement;
    fireEvent.focus(heightInput);
    fireEvent.change(heightInput, { target: { value: '9' } });
    fireEvent.keyDown(heightInput, { key: 'Escape' });
    expect(heightInput.value).toBe('121');
    expect(outlinedRect()).toEqual([609, 106, 859, 227]);
    expect(onClose).not.toHaveBeenCalled();

    // A size larger than the frame stops at its edge.
    fireEvent.focus(heightInput);
    fireEvent.change(heightInput, { target: { value: '9999' } });
    fireEvent.keyDown(heightInput, { key: 'Enter' });
    expect(outlinedRect()).toEqual([609, 106, 859, 600]);
  });

  it('moves the mouse pointer with W A S D and lists the shortcuts of each stage', async () => {
    const nudgeSpy = vi.spyOn(engineClient, 'nudgeSnapshotCursor').mockResolvedValue();
    const { overlay } = await renderStudio(dualMonitorFrame());

    fireEvent.keyDown(window, { key: 'w' });
    fireEvent.keyDown(window, { key: 'A', shiftKey: true });
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.keyDown(window, { key: 'd' });
    expect(nudgeSpy.mock.calls).toEqual([
      [0, -1],
      [-1, 0],
      [0, 1],
      [1, 0],
    ]);
    // The snapshot hotkey itself, pressed again, moves nothing.
    fireEvent.keyDown(window, { key: 'S', altKey: true, shiftKey: true });
    expect(nudgeSpy).toHaveBeenCalledTimes(4);

    // While aiming: six rows, in the bottom-left corner of the pointer's monitor.
    const panel = screen.getByTestId('snapshot-shortcut-panel');
    expect(widgetBox('snapshot-shortcut-panel')).toEqual({ left: 612, top: 387, scale: '1' });
    const labels = () =>
      Array.from(panel.querySelectorAll('[data-testid^="snapshot-shortcut-label-"]'), (el) =>
        el.textContent,
      );
    expect(labels()).toEqual([
      'Move the pointer',
      'Show / hide the magnifier',
      'Copy',
      'Save',
      'Pin to screen',
      'Draw a square, circle or straight line',
    ]);
    // Key caps carry text; the plus signs and the mouse are drawings.
    const keys = (row: string) => screen.getByTestId(`snapshot-shortcut-keys-${row}`);
    const plusSigns = (row: string) => keys(row).querySelectorAll('svg[aria-hidden="true"]').length;
    expect(keys('pointer')).toHaveTextContent('WASD');
    expect(plusSigns('pointer')).toBe(0);
    expect(keys('copy')).toHaveTextContent('CtrlC');
    expect(plusSigns('copy')).toBe(1);
    expect(keys('constrain')).toHaveTextContent('Shift');
    expect(plusSigns('constrain')).toBe(1);
    expect(within(keys('constrain')).getByRole('img', { name: 'Drag' })).toBeInTheDocument();

    // It follows the pointer to the other monitor, scaled like every widget there.
    await pointer('pointermove', window, 100, 100);
    expect(widgetBox('snapshot-shortcut-panel')).toEqual({ left: 18, top: 80, scale: '1.5' });

    // With a selection the arrow keys join the list; W A S D keep working.
    await drag(overlay, [700, 200], [800, 300]);
    expect(labels()).toEqual([
      'Move the pointer',
      'Move the selection',
      'Show / hide the magnifier',
      'Copy',
      'Save',
      'Pin to screen',
      'Draw a square, circle or straight line',
    ]);
    expect(widgetBox('snapshot-shortcut-panel')).toEqual({ left: 612, top: 355, scale: '1' });
    fireEvent.keyDown(window, { key: 'd' });
    expect(nudgeSpy).toHaveBeenLastCalledWith(1, 0);
    expect(nudgeSpy).toHaveBeenCalledTimes(5);
  });

  it('copies or saves the detected window straight from the keyboard', async () => {
    const copySpy = vi.spyOn(engineClient, 'copySnapshotToClipboard').mockResolvedValue(true);
    const saveSpy = vi.spyOn(engineClient, 'saveSnapshotPng').mockResolvedValue(true);
    const first = await renderStudio(dualMonitorFrame());

    await pointer('pointermove', window, 710, 110);
    fireEvent.keyDown(window, { key: 'c', ctrlKey: true });
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith(400, 320, expect.any(Uint8ClampedArray));
      expect(first.onCopied).toHaveBeenCalledTimes(1);
      expect(first.onClose).toHaveBeenCalledTimes(1);
    });

    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(first.onSaved).toHaveBeenCalledTimes(1);
    });
  });

  it('annotates the selection with the existing tools: shapes, text, undo, save and copy', async () => {
    const copySpy = vi.spyOn(engineClient, 'copySnapshotToClipboard').mockResolvedValue(true);
    const saveSpy = vi.spyOn(engineClient, 'saveSnapshotPng').mockResolvedValue(true);
    const { overlay, onClose, onCopied, onSaved } = await renderStudio(singleMonitorFrame());

    // 1. Drag a selection and enlarge it by its bottom-right handle.
    await drag(overlay, [100, 100], [499, 399]);
    expect(onClose).not.toHaveBeenCalled();
    expect(shownSize()).toBe('400 x 300');
    expect(screen.getByTestId('snapshot-toolbar')).toBeInTheDocument();
    await drag(screen.getByTestId('snapshot-handle-se'), [500, 400], [550, 420]);
    expect(shownSize()).toBe('450 x 320');

    // 2. Auto-trim snaps tightly around the 220x140 block (+6 px on each side).
    fireEvent.click(screen.getByTestId('snapshot-auto-trim'));
    expect(shownSize()).toBe('232 x 152');
    expect(outlinedRect()).toEqual([194, 144, 426, 296]);

    // 3. Rectangle, arrow and text annotations.
    const selBox = screen.getByTestId('snapshot-selection-box');
    fireEvent.click(screen.getByTestId('snapshot-tool-rect'));
    await drag(selBox, [210, 160], [290, 220]);
    const svg = screen.getByTestId('snapshot-annotations-svg');
    expect(svg.querySelectorAll('rect').length).toBe(1);
    // With a drawing tool active, the area around the selection is inert.
    await drag(overlay, [600, 400], [700, 500]);
    expect(outlinedRect()).toEqual([194, 144, 426, 296]);

    fireEvent.click(screen.getByTestId('snapshot-tool-arrow'));
    await drag(selBox, [220, 180], [310, 240]);
    expect(svg.querySelectorAll('polygon').length).toBe(1);

    // Clicking T arms the text tool without dropping a box; a click inside the selection
    // opens an auto-focused inline editor at that point.
    fireEvent.click(screen.getByTestId('snapshot-tool-text'));
    expect(screen.queryByTestId('snapshot-text-editor')).toBeNull();
    await pointer('pointerdown', selBox, 230, 200);
    expect(await screen.findByTestId('snapshot-text-editor')).toBeInTheDocument();
    const textInput = await screen.findByTestId('snapshot-text-input');
    expect(document.activeElement).toBe(textInput);

    // Style changes on the toolbar keep the focus in the editor.
    fireEvent.click(screen.getByTestId('snapshot-text-bg-toggle'));
    expect(document.activeElement).toBe(textInput);

    // Keys typed into the editor are text: W does not move the pointer, Enter does not copy.
    const nudgeSpy = vi.spyOn(engineClient, 'nudgeSnapshotCursor').mockResolvedValue();
    fireEvent.change(textInput, { target: { value: 'Key formula' } });
    fireEvent.keyDown(textInput, { key: 'w' });
    fireEvent.keyDown(textInput, { key: 'Enter' });
    expect(nudgeSpy).not.toHaveBeenCalled();
    expect(copySpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('snapshot-text-editor')).toBeInTheDocument();
    fireEvent.keyDown(textInput, { key: 'Enter', ctrlKey: true });
    expect(screen.queryByTestId('snapshot-text-editor')).toBeNull();

    const textLayer = screen.getByTestId('snapshot-text-layer');
    expect(textLayer.textContent).toContain('Key formula');

    // Placed text: double-click re-edits in place, a press elsewhere commits.
    const placedText = textLayer.querySelector('[data-testid^="snapshot-text-item-"]') as HTMLElement;
    expect(placedText).not.toBeNull();
    expect(placedText.getAttribute('data-bg')).toBe('true');
    fireEvent.doubleClick(placedText);
    const reEditInput = await screen.findByTestId('snapshot-text-input');
    fireEvent.change(reEditInput, { target: { value: 'Updated formula' } });
    await pointer('pointerdown', selBox, 210, 160);
    expect(screen.queryByTestId('snapshot-text-editor')).toBeNull();
    expect(textLayer.textContent).toContain('Updated formula');

    // Selecting placed text, toggling its pill off, Delete, then undo and redo.
    const updatedEl = textLayer.querySelector('[data-testid^="snapshot-text-item-"]') as HTMLElement;
    await pointer('pointerdown', updatedEl, 235, 205);
    await pointer('pointerup', window, 235, 205);
    expect(updatedEl.getAttribute('data-selected')).toBe('true');
    fireEvent.click(screen.getByTestId('snapshot-text-bg-toggle'));
    expect(updatedEl.getAttribute('data-bg')).toBe('false');

    // Arrow keys move the selected text, not the selection.
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(outlinedRect()).toEqual([194, 144, 426, 296]);

    const textItems = () => textLayer.querySelectorAll('[data-testid^="snapshot-text-item-"]');
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(textItems().length).toBe(0);
    fireEvent.click(screen.getByTestId('snapshot-undo'));
    expect(textItems().length).toBe(1);
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    expect(textItems().length).toBe(0);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(textItems().length).toBe(1);

    // 4. Save, then copy: the cropped 232x152 pixels go to the clipboard.
    fireEvent.click(screen.getByTestId('snapshot-save'));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(onSaved).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(screen.getByTestId('snapshot-confirm'));
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith(232, 152, expect.any(Uint8ClampedArray));
      expect(onCopied).toHaveBeenCalledTimes(1);
    });
  });

  it('starts the system capture from the shell button and the default in-app shortcut', async () => {
    const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
    const triggerSpy = vi.spyOn(engineClient, 'triggerSystemSnapshot').mockResolvedValue(true);

    render(
      <I18nextProvider i18n={i18n}>
        <App />
      </I18nextProvider>,
    );

    const snapshotBtn = await screen.findByTestId('shell-snapshot-btn');
    expect(snapshotBtn).toHaveAttribute('title', 'Capture & Annotate Snapshot (Alt+Shift+S)');
    fireEvent.click(snapshotBtn);
    await waitFor(() => {
      expect(triggerSpy).toHaveBeenCalledTimes(1);
    });
    // The capture UI lives in the shell's overlay window, never inside the main window.
    expect(screen.queryByTestId('snapshot-studio-overlay')).toBeNull();
    expect(screen.queryByTestId('shell-toast')).toBeNull();

    // The former default is left to the apps that register it system-wide.
    fireEvent.keyDown(window, { key: 'A', ctrlKey: true, shiftKey: true });
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    expect(triggerSpy).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'S', altKey: true, shiftKey: true });
    await waitFor(() => {
      expect(triggerSpy).toHaveBeenCalledTimes(2);
    });

    // Where the screen cannot be captured, the shell says so.
    triggerSpy.mockResolvedValue(false);
    fireEvent.click(snapshotBtn);
    expect(await screen.findByTestId('shell-toast')).toHaveTextContent(
      'Could not capture the screen',
    );
  });

  it('follows the configured hotkey in the in-app shortcut, the button tooltip and the palette entry', async () => {
    const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
    const triggerSpy = vi.spyOn(engineClient, 'triggerSystemSnapshot').mockResolvedValue(true);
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
    expect(triggerSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    await waitFor(() => {
      expect(triggerSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps the default in-app shortcut while the system-wide hotkey is switched off', async () => {
    const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
    const triggerSpy = vi.spyOn(engineClient, 'triggerSystemSnapshot').mockResolvedValue(true);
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
    await waitFor(() => {
      expect(triggerSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('loads the pending frame in the overlay window and manages hotkey presets in Settings', async () => {
    const i18n = await initI18nWithManifest(defaultManifest, loadDefaultDictionaries(), 'en');
    const mockFrame = makeSolidWithContentBox(1280, 720, [250, 250, 250], [20, 40, 80], {
      x: 100,
      y: 80,
      w: 300,
      h: 200,
    });
    const takeSpy = vi.spyOn(engineClient, 'takePendingScreenSnapshot').mockResolvedValue({
      ...mockFrame,
      meta: {
        origin: [1920, 0],
        monitors: [{ rect: [1920, 0, 3200, 720], scale: 1, primary: false }],
        cursor: [2020, 100],
        windows: [{ r: [2000, 60, 2400, 300] }],
      },
    });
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

    // The window is revealed only after the frame is on the canvas.
    expect(showSpy).not.toHaveBeenCalled();
    expect(await screen.findByTestId('snapshot-studio-overlay')).toBeInTheDocument();
    expect(takeSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(showSpy).toHaveBeenCalledTimes(1);
    });
    // The window under the pointer at capture time is offered at once, in stage pixels.
    expect(outlinedRect()).toEqual([80, 60, 480, 300]);
    expect(screen.getByTestId('snapshot-magnifier-position')).toHaveTextContent(
      'Position: 2020, 100',
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('snapshot-studio-overlay')).toBeNull();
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

    const modal = screen.getByTestId('entitlement-modal');
    expect(within(modal).getByTestId('snapshot-hotkey-status')).toHaveTextContent(
      'Ctrl+Shift+A is already used by another app',
    );
    // The new default leads the presets; a previously saved shortcut stays selected and offered.
    const hotkeySelect = within(modal).getByTestId<HTMLSelectElement>('snapshot-hotkey-select');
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
