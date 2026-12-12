import { describe, expect, it } from 'vitest';
import { formatColor, isDarkPixel, pixelAt, type Rgb } from '../components/snapshot/model/color';
import {
  buildSnapshotFrame,
  clampPointToMonitors,
  monitorAt,
  moveRectInMonitors,
  type SnapshotFrame,
  type StageMonitor,
  type StageWindow,
} from '../components/snapshot/model/frame';
import { computeStageScale } from '../components/snapshot/SnapshotStudio';
import {
  handleAnchor,
  moveRect,
  rectFromDrag,
  rectHeight,
  rectWidth,
  resizeRect,
  resizeRectTo,
  type PxRect,
} from '../components/snapshot/model/geometry';
import {
  placeMagnifier,
  placeSizeLabel,
  sizeLabelWidth,
} from '../components/snapshot/model/placement';
import {
  detectTarget,
  detectionShowsHandles,
  pickWindowRect,
} from '../components/snapshot/model/windows';
import { crosshairCursor } from '../components/snapshot/tokens';
import { decodeSnapshotFramePayload } from '../services/snapshotClient';

/**
 * Coordinate fixtures for `docs/snapshot-studio.md`: a 1920x1080 monitor at 150 % next to a
 * 2560x1440 monitor at 100 %. The desktop starts at (0, 0), so stage and desktop pixels coincide.
 */

function rect(left: number, top: number, right: number, bottom: number): PxRect {
  return { left, top, right, bottom };
}

/** A rectangle given by its first and last pixel on both axes. */
function inclusive(x0: number, x1: number, y0: number, y1: number): PxRect {
  return rect(x0, y0, x1 + 1, y1 + 1);
}

const PRIMARY: StageMonitor = { rect: rect(0, 0, 1920, 1080), scale: 1.5, primary: true };
const SECONDARY: StageMonitor = { rect: rect(1920, 0, 4480, 1440), scale: 1, primary: false };
const DESKTOP = rect(0, 0, 4480, 1440);

function box(left: number, top: number, width: number, height: number) {
  return expect.objectContaining({ left, top, width, height });
}

describe('snapshot placement across monitor scales', () => {
  it('hangs the magnifier below-right of the pointer and flips it at the monitor edges', () => {
    const cases: [[number, number], [number, number]][] = [
      [[3820, 320], [3840, 340]],
      [[4440, 520], [4260, 540]],
      [[3420, 1400], [3440, 1150]],
      [[4440, 1380], [4260, 1130]],
      [[3620, 6], [3640, 26]],
    ];
    for (const [[x, y], [left, top]] of cases) {
      expect(placeMagnifier({ x, y }, SECONDARY), `pointer ${x},${y}`).toEqual(
        box(left, top, 160, 230),
      );
    }
  });

  it('scales the magnifier and its distance with the monitor (section 12)', () => {
    expect(placeMagnifier({ x: 100, y: 100 }, PRIMARY)).toEqual(box(130, 130, 240, 345));
    // The right edge of the primary monitor flips it, although the desktop goes on.
    expect(placeMagnifier({ x: 1800, y: 100 }, PRIMARY)).toEqual(box(1530, 130, 240, 345));
    expect(placeMagnifier({ x: 100, y: 900 }, PRIMARY)).toEqual(box(130, 525, 240, 345));
    // A monitor shorter than two magnifiers: it stays on screen instead of flipping off it.
    const small: StageMonitor = { rect: rect(0, 0, 960, 540), scale: 1.5, primary: true };
    expect(placeMagnifier({ x: 300, y: 200 }, small)).toEqual(box(330, 0, 240, 345));
    expect(placeMagnifier({ x: 900, y: 500 }, small)).toEqual(box(630, 125, 240, 345));
  });

  it('puts the size label above the rectangle, or inside one that touches the top', () => {
    expect(placeSizeLabel(inclusive(2400, 3050, 820, 1080), SECONDARY)).toEqual({
      ...{ left: 2400, top: 788, width: 92, height: 26 },
      inside: false,
    });
    expect(placeSizeLabel(inclusive(2401, 3050, 821, 1080), SECONDARY)).toEqual(
      box(2401, 789, 92, 26),
    );
    expect(placeSizeLabel(rect(2040, 90, 2822, 626), SECONDARY)).toEqual(box(2040, 58, 92, 26));
    expect(placeSizeLabel(SECONDARY.rect, SECONDARY)).toEqual({
      ...{ left: 1926, top: 6, width: 106, height: 26 },
      inside: true,
    });
    // 150 %: 138x39, 9 px above the rectangle.
    expect(placeSizeLabel(rect(300, 300, 700, 600), PRIMARY)).toEqual(box(300, 252, 138, 39));
    expect(placeSizeLabel(rect(300, 40, 700, 600), PRIMARY)).toEqual({
      ...{ left: 309, top: 49, width: 138, height: 39 },
      inside: true,
    });
  });

  it('widens the size label by 7 px per digit', () => {
    expect(sizeLabelWidth(650, 260)).toBe(92);
    expect(sizeLabelWidth(2560, 1440)).toBe(106);
    expect(sizeLabelWidth(99, 8)).toBe(71);
  });

  it('clamps the size label within its monitor at the right and bottom edges', () => {
    // Near the right seam of the 150 % monitor (40x200 = 5 digits): width = 85 * 1.5 = 127.5, clamped to 1920 - 127.5 = 1792.5.
    expect(placeSizeLabel(rect(1880, 100, 1920, 300), PRIMARY)).toEqual({
      left: 1792.5,
      top: 52,
      width: 127.5,
      height: 39,
      inside: false,
    });
    // Touching top-right corner (40x100 = 5 digits) falls back inside and stays within both monitor edges.
    expect(placeSizeLabel(rect(1880, 0, 1920, 100), PRIMARY)).toEqual({
      left: 1792.5,
      top: 9,
      width: 127.5,
      height: 39,
      inside: true,
    });
    // Tiny selection at bottom-right corner (20x20 = 4 digits, width = 78 * 1.5 = 117) keeps the inside label within monitor bottom.
    expect(placeSizeLabel(rect(1900, 1060, 1920, 1080), PRIMARY, [{ left: 1800, top: 1000, width: 200, height: 60 }])).toEqual({
      left: 1803,
      top: 1041,
      width: 117,
      height: 39,
      inside: true,
    });
  });

  it('keeps pointer clamping and movement out of mixed-height dead zones', () => {
    const monitors = [PRIMARY, SECONDARY];
    // Below PRIMARY (1920x1080) beside SECONDARY (2560x1440) is dead space: clamps onto PRIMARY bottom.
    expect(clampPointToMonitors({ x: 500, y: 1300 }, monitors, DESKTOP)).toEqual({
      x: 500,
      y: 1079,
    });
    // Inside SECONDARY stays untouched.
    expect(clampPointToMonitors({ x: 2500, y: 1300 }, monitors, DESKTOP)).toEqual({
      x: 2500,
      y: 1300,
    });
    // Moving down on PRIMARY stops at y = 1080 instead of entering dead space.
    expect(moveRectInMonitors(rect(100, 900, 300, 1050), 0, 200, DESKTOP, monitors)).toEqual(
      rect(100, 930, 300, 1080),
    );
    // Once on SECONDARY, moving down reaches y = 1440.
    expect(moveRectInMonitors(rect(2000, 900, 2200, 1050), 0, 500, DESKTOP, monitors)).toEqual(
      rect(2000, 1290, 2200, 1440),
    );
  });

  it('computes per-axis stageScale from the viewport so outermost pixels remain reachable', () => {
    const scale = computeStageScale(4480, 1440, { width: 2986, height: 960 }, 1.5);
    expect(4480 * scale.x).toBe(2986);
    expect(1440 * scale.y).toBe(960);
    // Even with a 1-px viewport rounding difference, clientX = 2986 reaches the rightmost pixel 4479.
    expect(Math.round(2986 / scale.x)).toBe(4480);
  });

  it('enlarges the aiming cursor with the monitor, hot spot in its middle', () => {
    expect(crosshairCursor()).toContain("width='24' height='24'");
    expect(crosshairCursor()).toMatch(/\) 12 12, crosshair$/);
    expect(crosshairCursor(1.5)).toContain("width='36' height='36'");
    expect(crosshairCursor(1.5)).toMatch(/\) 18 18, crosshair$/);
    // Never smaller than designed, never beyond what browsers accept as a cursor.
    expect(crosshairCursor(0.5)).toBe(crosshairCursor());
    expect(crosshairCursor(8)).toContain("width='128' height='128'");
  });
});

describe('snapshot selection geometry', () => {
  it('counts both end pixels of a drag, in any direction', () => {
    const dragged = rectFromDrag({ x: 2401, y: 821 }, { x: 3050, y: 1080 }, DESKTOP);
    expect(dragged).toEqual(inclusive(2401, 3050, 821, 1080));
    expect([rectWidth(dragged), rectHeight(dragged)]).toEqual([650, 260]);
    expect(rectFromDrag({ x: 3050, y: 1080 }, { x: 2401, y: 821 }, DESKTOP)).toEqual(dragged);
    // A press without movement selects that one pixel.
    expect(rectFromDrag({ x: 10, y: 20 }, { x: 10, y: 20 }, DESKTOP)).toEqual(rect(10, 20, 11, 21));
    // The pointer may leave the frame; the selection may not.
    expect(rectFromDrag({ x: 4400, y: 1400 }, { x: 9000, y: 9000 }, DESKTOP)).toEqual(
      rect(4400, 1400, 4480, 1440),
    );
  });

  it('makes a square of the longer side with Shift, cut off by the frame', () => {
    // Enough room: the longer side wins.
    expect(rectFromDrag({ x: 2000, y: 100 }, { x: 2649, y: 359 }, DESKTOP, true)).toEqual(
      rect(2000, 100, 2650, 750),
    );
    // 619 rows are left below the start: the square stops at the bottom edge.
    expect(rectFromDrag({ x: 2401, y: 821 }, { x: 3050, y: 1080 }, DESKTOP, true)).toEqual(
      rect(2401, 821, 3020, 1440),
    );
    // Dragging up and to the left grows the square that way.
    expect(rectFromDrag({ x: 500, y: 400 }, { x: 301, y: 350 }, DESKTOP, true)).toEqual(
      rect(301, 201, 501, 401),
    );
    expect(rectFromDrag({ x: 100, y: 50 }, { x: 0, y: 0 }, DESKTOP, true)).toEqual(
      rect(50, 0, 101, 51),
    );
  });

  it('moves a selection without resizing it and stops at the frame', () => {
    const selection = rect(100, 100, 500, 400);
    expect(moveRect(selection, 1, 0, DESKTOP)).toEqual(rect(101, 100, 501, 400));
    expect(moveRect(selection, -500, -500, DESKTOP)).toEqual(rect(0, 0, 400, 300));
    expect(moveRect(selection, 9000, 9000, DESKTOP)).toEqual(rect(4080, 1140, 4480, 1440));
  });

  it('resizes by the handle that is dragged and never below one pixel', () => {
    const selection = rect(100, 100, 500, 400);
    expect(handleAnchor(selection, 'se')).toEqual({ x: 499, y: 399 });
    expect(handleAnchor(selection, 'nw')).toEqual({ x: 100, y: 100 });
    expect(handleAnchor(selection, 'n')).toEqual({ x: 299, y: 100 });

    expect(resizeRect(selection, 'se', { x: 549, y: 419 }, DESKTOP)).toEqual(
      rect(100, 100, 550, 420),
    );
    expect(resizeRect(selection, 'nw', { x: 90, y: 80 }, DESKTOP)).toEqual(rect(90, 80, 500, 400));
    // An edge handle changes one side only.
    expect(resizeRect(selection, 'e', { x: 700, y: 9999 }, DESKTOP)).toEqual(
      rect(100, 100, 701, 400),
    );
    expect(resizeRect(selection, 'n', { x: 0, y: 150 }, DESKTOP)).toEqual(rect(100, 150, 500, 400));
    // Dragged past the opposite side: one pixel remains.
    expect(resizeRect(selection, 'w', { x: 900, y: 0 }, DESKTOP)).toEqual(rect(499, 100, 500, 400));
    expect(resizeRect(selection, 's', { x: 0, y: 0 }, DESKTOP)).toEqual(rect(100, 100, 500, 101));
  });

  it('applies a typed size from the top-left corner, inside the frame', () => {
    const selection = rect(4000, 1000, 4100, 1100);
    expect(resizeRectTo(selection, 300, 200, DESKTOP)).toEqual(rect(4000, 1000, 4300, 1200));
    expect(resizeRectTo(selection, 5000, 5000, DESKTOP)).toEqual(rect(4000, 1000, 4480, 1440));
    expect(resizeRectTo(selection, 0, -3, DESKTOP)).toEqual(rect(4000, 1000, 4001, 1001));
  });
});

describe('snapshot window detection', () => {
  // A window with nested child windows in front of the desktop.
  const windows: StageWindow[] = [
    {
      rect: rect(2040, 90, 2822, 626),
      children: [
        {
          rect: rect(2100, 200, 2420, 420),
          children: [{ rect: rect(2140, 260, 2280, 350), children: [] }],
        },
        { rect: rect(2500, 200, 2660, 244), children: [] },
      ],
    },
    { rect: rect(1800, 700, 2200, 1000), children: [] },
    { rect: DESKTOP, children: [] },
  ];
  const frame: SnapshotFrame = {
    width: 4480,
    height: 1440,
    rgba: new Uint8ClampedArray(0),
    origin: { x: 0, y: 0 },
    monitors: [PRIMARY, SECONDARY],
    windows,
    cursor: null,
  };

  it('picks the deepest child window under the pointer', () => {
    expect(pickWindowRect(windows, { x: 2050, y: 100 })).toEqual(rect(2040, 90, 2822, 626));
    expect(pickWindowRect(windows, { x: 2110, y: 210 })).toEqual(rect(2100, 200, 2420, 420));
    expect(pickWindowRect(windows, { x: 2150, y: 270 })).toEqual(rect(2140, 260, 2280, 350));
    expect(pickWindowRect(windows, { x: 2510, y: 210 })).toEqual(rect(2500, 200, 2660, 244));
    expect(pickWindowRect([], { x: 10, y: 10 })).toBeNull();
  });

  it('offers the whole monitor over the bare desktop and cuts windows to the monitor', () => {
    expect(detectTarget(frame, { x: 3000, y: 1200 })).toEqual(SECONDARY.rect);
    expect(detectTarget(frame, { x: 100, y: 100 })).toEqual(PRIMARY.rect);
    // A window lying across both monitors is offered per monitor.
    expect(detectTarget(frame, { x: 1850, y: 800 })).toEqual(rect(1800, 700, 1920, 1000));
    expect(detectTarget(frame, { x: 2000, y: 800 })).toEqual(rect(1920, 700, 2200, 1000));
    // Without any window information the monitor is still on offer.
    expect(detectTarget({ ...frame, windows: [] }, { x: 2000, y: 800 })).toEqual(SECONDARY.rect);
  });

  it('shows handles on detected windows from 100 px on the shorter side', () => {
    expect(detectionShowsHandles(rect(2040, 90, 2822, 626))).toBe(true);
    expect(detectionShowsHandles(rect(2100, 200, 2420, 420))).toBe(true);
    expect(detectionShowsHandles(rect(2140, 260, 2280, 350))).toBe(false);
    expect(detectionShowsHandles(rect(2500, 200, 2660, 244))).toBe(false);
    expect(detectionShowsHandles(rect(0, 0, 500, 100))).toBe(true);
    expect(detectionShowsHandles(rect(0, 0, 500, 99))).toBe(false);
  });

  it('assigns a point beside a smaller monitor to the nearest monitor', () => {
    expect(monitorAt(frame.monitors, { x: 100, y: 100 })).toBe(PRIMARY);
    expect(monitorAt(frame.monitors, { x: 1920, y: 0 })).toBe(SECONDARY);
    // Below the primary monitor there is no screen: 1080 to 1440 belongs to no one.
    expect(monitorAt(frame.monitors, { x: 100, y: 1300 })).toBe(PRIMARY);
    expect(monitorAt(frame.monitors, { x: 1900, y: 1400 })).toBe(SECONDARY);
  });
});

describe('snapshot frame payload', () => {
  function encodeFrame(width: number, height: number, meta: string | null): Uint8Array {
    const pixels = width * height * 4;
    const metaBytes = meta === null ? new Uint8Array(0) : new TextEncoder().encode(meta);
    const bytes = new Uint8Array(8 + pixels + metaBytes.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, width, true);
    view.setUint32(4, height, true);
    for (let i = 0; i < pixels; i += 1) bytes[8 + i] = i % 251;
    bytes.set(metaBytes, 8 + pixels);
    return bytes;
  }

  const META = JSON.stringify({
    origin: [-1920, 0],
    monitors: [
      { rect: [-1920, 0, 0, 1080], scale: 1.5, primary: false },
      { rect: [0, 0, 2560, 1440], scale: 1, primary: true },
    ],
    cursor: [-100, 50],
    windows: [{ r: [-1900, 10, -100, 900], c: [{ r: [-1800, 100, -200, 500] }] }],
  });

  it('decodes pixels as a view and the metadata behind them', () => {
    const bytes = encodeFrame(3, 2, META);
    const payload = decodeSnapshotFramePayload(bytes.buffer as ArrayBuffer);
    expect(payload).not.toBeNull();
    expect([payload!.width, payload!.height, payload!.rgba.length]).toEqual([3, 2, 24]);
    expect(payload!.rgba[5]).toBe(5);
    // A view into the received bytes, not a copy.
    expect(payload!.rgba.buffer).toBe(bytes.buffer);
    expect(payload!.meta?.origin).toEqual([-1920, 0]);
    expect(payload!.meta?.monitors).toHaveLength(2);
    expect(payload!.meta?.windows[0].c?.[0].r).toEqual([-1800, 100, -200, 500]);

    // The JSON-array fallback of the IPC layer decodes the same way.
    expect(decodeSnapshotFramePayload(Array.from(bytes))?.meta?.cursor).toEqual([-100, 50]);
  });

  it('tolerates missing or broken metadata and refuses truncated frames', () => {
    expect(decodeSnapshotFramePayload(encodeFrame(2, 2, null))?.meta).toBeNull();
    expect(decodeSnapshotFramePayload(encodeFrame(2, 2, '{"origin":'))?.meta).toBeNull();
    expect(decodeSnapshotFramePayload(encodeFrame(2, 2, '{"origin":[0,0]}'))?.meta).toBeNull();
    // Unusable entries are dropped, the rest is kept.
    const partial = decodeSnapshotFramePayload(
      encodeFrame(
        2,
        2,
        '{"origin":[0,0],"cursor":[1,1],"monitors":[{"rect":[0,0,2]},{"rect":[0,0,2,2]}],"windows":[{"r":"x"},{"r":[0,0,1,1],"c":7}]}',
      ),
    );
    expect(partial?.meta?.monitors).toEqual([{ rect: [0, 0, 2, 2], scale: 1, primary: false }]);
    expect(partial?.meta?.windows).toEqual([{ r: [0, 0, 1, 1] }]);

    expect(decodeSnapshotFramePayload(new Uint8Array(4))).toBeNull();
    expect(decodeSnapshotFramePayload(encodeFrame(4, 4, null).subarray(0, 40))).toBeNull();
    expect(decodeSnapshotFramePayload(encodeFrame(0, 4, null))).toBeNull();
  });

  it('turns desktop coordinates into stage pixels', () => {
    const meta = decodeSnapshotFramePayload(encodeFrame(1, 1, META))!.meta;
    const frame = buildSnapshotFrame({
      width: 4480,
      height: 1440,
      rgba: new Uint8ClampedArray(0),
      meta,
    });
    expect(frame.origin).toEqual({ x: -1920, y: 0 });
    expect(frame.monitors).toEqual([
      { rect: rect(0, 0, 1920, 1080), scale: 1.5, primary: false },
      { rect: rect(1920, 0, 4480, 1440), scale: 1, primary: true },
    ]);
    expect(frame.cursor).toEqual({ x: 1820, y: 50 });
    expect(frame.windows).toEqual([
      {
        rect: rect(20, 10, 1820, 900),
        children: [{ rect: rect(120, 100, 1720, 500), children: [] }],
      },
    ]);
  });

  it('treats a frame without metadata as one monitor', () => {
    const frame = buildSnapshotFrame(
      { width: 800, height: 600, rgba: new Uint8ClampedArray(0), meta: null },
      1.25,
    );
    expect(frame.monitors).toEqual([{ rect: rect(0, 0, 800, 600), scale: 1.25, primary: true }]);
    expect(frame.windows).toEqual([]);
    expect(frame.cursor).toBeNull();
    expect(detectTarget(frame, { x: 10, y: 10 })).toEqual(rect(0, 0, 800, 600));
  });
});

describe('snapshot pixel colors', () => {
  it('reads a pixel and formats it the two ways the magnifier shows', () => {
    const rgba = new Uint8ClampedArray([255, 127, 0, 255, 1, 2, 3, 255]);
    const frame: SnapshotFrame = {
      width: 2,
      height: 1,
      rgba,
      origin: { x: 0, y: 0 },
      monitors: [{ rect: rect(0, 0, 2, 1), scale: 1, primary: true }],
      windows: [],
      cursor: null,
    };
    expect(pixelAt(frame, { x: 0, y: 0 })).toEqual([255, 127, 0]);
    expect(pixelAt(frame, { x: 1, y: 0 })).toEqual([1, 2, 3]);
    expect(pixelAt(frame, { x: 2, y: 0 })).toBeNull();
    expect(pixelAt(frame, { x: 0, y: -1 })).toBeNull();
    expect(formatColor([255, 127, 0], 'rgb')).toBe('255, 127, 0');
    expect(formatColor([255, 127, 0], 'hex')).toBe('#ff7f00');
    expect(formatColor([1, 2, 3], 'hex')).toBe('#010203');
  });

  it('tells dark pixels from light ones as the magnifier border does (section 3.5)', () => {
    const dark: Rgb[] = [
      [0, 0, 0],
      [255, 0, 0],
      [0, 255, 0],
    ];
    const light: Rgb[] = [
      [255, 255, 255],
      [0xf9, 0xf1, 0xec],
      [0x7a, 0xa7, 0xe8],
      [0xf0, 0xf0, 0xf0],
      [0xcf, 0xe3, 0xff],
    ];
    for (const color of dark) expect(isDarkPixel(color), color.join()).toBe(true);
    for (const color of light) expect(isDarkPixel(color), color.join()).toBe(false);
  });
});
