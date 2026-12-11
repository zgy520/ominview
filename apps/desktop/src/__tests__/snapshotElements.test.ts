import { describe, expect, it } from 'vitest';
import { defaultSnapshotFileName } from '../components/snapshot/exportActions';
import {
  boxFromPixels,
  constrainLine,
  elementBounds,
  elementHandles,
  keepReachable,
  moveElement,
  resizeElement,
  type ArrowElement,
  type EllipseElement,
  type HighlightElement,
  type MosaicElement,
  type PenElement,
  type RectElement,
  type SnapshotElement,
  type TextElement,
  type WatermarkElement,
} from '../components/snapshot/model/elements';
import type { PxRect } from '../components/snapshot/model/geometry';
import { hitTestElements } from '../components/snapshot/model/hitTest';
import {
  canRedo,
  canUndo,
  createHistory,
  HISTORY_LIMIT,
  pushHistory,
  redoHistory,
  undoHistory,
} from '../components/snapshot/model/history';
import {
  placeSecondaryBar,
  placeSizeLabel,
  placeToolbar,
} from '../components/snapshot/model/placement';
import type { StageMonitor } from '../components/snapshot/model/frame';
import {
  secondaryBarLayout,
  toolDigit,
  toolForDigit,
  TOOL_IDS,
  TOOLBAR_LAYOUT,
} from '../components/snapshot/model/toolbar';
import {
  changeToolSettings,
  clampOpacity,
  clampWatermarkText,
  defaultToolSettings,
  sanitizeToolSettings,
  type ToolSettings,
} from '../components/snapshot/model/toolSettings';
import { compositeSnapshot, drawElements } from '../components/snapshot/render/composite';
import { applyDimLayer, dimLayer } from '../components/snapshot/render/dim';
import {
  arrowHeadSize,
  drawPaint,
  elementPaints,
  toSvgPath,
  type PathCommand,
} from '../components/snapshot/render/paths';
import {
  composeRaster,
  mosaicRegions,
  regionRect,
  regionsBounds,
  type MosaicRegion,
  type RasterSource,
} from '../components/snapshot/render/raster';
import {
  approximateMeasurer,
  measureTextBox,
  textBoxOrigin,
  textGeometry,
  textInkColor,
} from '../components/snapshot/render/text';
import { watermarkLayout } from '../components/snapshot/render/watermark';
import { MOSAIC, OPACITY, PALETTE, TOOLBAR, WATERMARK } from '../components/snapshot/tokens';
import { drawingTool, restyleElement } from '../components/snapshot/tools';
import {
  restyleText,
  startTextDraft,
  textElementFromDraft,
} from '../components/snapshot/tools/text';
import {
  applyWatermark,
  findWatermark,
  sameWatermark,
} from '../components/snapshot/tools/watermark';

const RED = PALETTE[0];
const SETTINGS = defaultToolSettings();
const SMEARING: ToolSettings = { ...SETTINGS, mosaic: { mode: 'smear', block: 16 } };

function rect(left: number, top: number, right: number, bottom: number): PxRect {
  return { left, top, right, bottom };
}

function rectEl(x: number, y: number, w: number, h: number, id = 'r'): RectElement {
  return { id, kind: 'rect', x, y, w, h, color: RED, width: 4 };
}

function arrowEl(x1: number, y1: number, x2: number, y2: number, style = 'arrow'): ArrowElement {
  return { id: 'a', kind: 'arrow', style: style as ArrowElement['style'], x1, y1, x2, y2, color: RED, width: 4 };
}

function highlightEl(
  x: number,
  y: number,
  w: number,
  h: number,
  shape: HighlightElement['shape'] = 'rect',
  dim = 0.5,
  id = 'h',
): HighlightElement {
  return { id, kind: 'highlight', x, y, w, h, shape, dim };
}

/** A line smeared through `points` with the pixelation tool. */
function smearEl(points: [number, number][], block: number, id = 's'): MosaicElement {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    id,
    kind: 'mosaic',
    x: Math.min(...xs),
    y: Math.min(...ys),
    w: Math.max(...xs) - Math.min(...xs),
    h: Math.max(...ys) - Math.min(...ys),
    block,
    stroke: { points: points.map(([x, y]) => ({ x, y })), width: Math.round(block * MOSAIC.brushBlocks) },
  };
}

/** Draws with a tool the way the pointer does: press, moves, release. */
function draw(
  toolId: Parameters<typeof drawingTool>[0],
  points: [number, number][],
  constrain = false,
  settings: ToolSettings = SETTINGS,
): { el: SnapshotElement; kept: boolean } {
  const tool = drawingTool(toolId);
  if (!tool) throw new Error(`no tool ${toolId}`);
  const start = { x: points[0][0], y: points[0][1] };
  let el = tool.begin(start, settings, 'draft');
  if (!el) throw new Error(`${toolId} does not draw by dragging`);
  for (const [x, y] of points.slice(1)) el = tool.drag(el, start, { x, y }, constrain);
  return { el, kept: tool.keep(el) };
}

describe('snapshot drawing tools', () => {
  it('draws a rectangle over the pixels of the drag, both end pixels included', () => {
    // A drag from pixel 540 to pixel 615 puts the line's middle on 540 and 616.
    expect(draw('rect', [[540, 870], [615, 925]]).el).toMatchObject({
      kind: 'rect', x: 540, y: 870, w: 76, h: 56, color: RED, width: 4,
    });
    expect(draw('rect', [[615, 925], [540, 870]]).el).toMatchObject({ x: 540, y: 870, w: 76, h: 56 });
    // Shift: a square of the longer side, growing in the direction of the drag.
    expect(draw('rect', [[100, 100], [160, 120]], true).el).toMatchObject({ x: 100, y: 100, w: 61, h: 61 });
    expect(draw('rect', [[100, 100], [40, 90]], true).el).toMatchObject({ x: 40, y: 40, w: 61, h: 61 });
    expect(boxFromPixels({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual({ x: 5, y: 5, w: 1, h: 1 });
  });

  it('keeps what was dragged and drops a mere click', () => {
    expect(draw('rect', [[10, 10]]).kept).toBe(false);
    expect(draw('rect', [[10, 10], [12, 11]]).kept).toBe(false);
    expect(draw('rect', [[10, 10], [13, 10]]).kept).toBe(true);
    expect(draw('ellipse', [[10, 10], [10, 13]]).kept).toBe(true);
    expect(draw('arrow', [[10, 10], [12, 12]]).kept).toBe(false);
    expect(draw('arrow', [[10, 10], [13, 13]]).kept).toBe(true);
    // A pixelated region needs both sides.
    expect(draw('mosaic', [[10, 10], [40, 11]]).kept).toBe(false);
    expect(draw('mosaic', [[10, 10], [40, 40]]).kept).toBe(true);
    expect(draw('pen', [[10, 10]]).kept).toBe(false);
  });

  it('draws ellipses, arrows, freehand lines and pixelated regions with their settings', () => {
    expect(draw('ellipse', [[0, 0], [99, 49]]).el).toMatchObject({ kind: 'ellipse', x: 0, y: 0, w: 100, h: 50 });
    expect(draw('ellipse', [[0, 0], [99, 49]], true).el).toMatchObject({ w: 100, h: 100 });

    expect(draw('arrow', [[815, 925], [935, 835]]).el).toMatchObject({
      kind: 'arrow', style: 'arrow', x1: 815, y1: 925, x2: 935, y2: 835, width: 4,
    });
    // Shift keeps a line on a multiple of 45 degrees without changing its length much.
    expect(draw('arrow', [[100, 100], [200, 108]], true).el).toMatchObject({ x2: 200, y2: 100 });
    expect(draw('arrow', [[100, 100], [170, 160]], true).el).toMatchObject({ x2: 165, y2: 165 });
    expect(constrainLine({ x: 0, y: 0 }, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });

    const stroke = draw('pen', [[10, 10], [11, 10], [14, 10], [14, 30]]).el as PenElement;
    // The second point is closer than a pixel and a half to the first and is left out.
    expect(stroke.points).toEqual([{ x: 10, y: 10 }, { x: 14, y: 10 }, { x: 14, y: 30 }]);
    expect((draw('pen', [[10, 10], [30, 12], [80, 40]], true).el as PenElement).points).toEqual([
      { x: 10, y: 10 },
      { x: 80, y: 40 },
    ]);

    expect(draw('mosaic', [[20, 20], [59, 39]]).el).toEqual({
      id: 'draft', kind: 'mosaic', x: 20, y: 20, w: 40, h: 20, block: MOSAIC.initial,
    });
  });

  it('smears pixelation along the path of the pointer, two and a half blocks wide', () => {
    const { el, kept } = draw('mosaic', [[100, 100], [101, 100], [130, 100], [130, 160]], false, SMEARING);
    // The second point is closer than two pixels to the first and is left out.
    expect(el).toEqual({
      id: 'draft', kind: 'mosaic', x: 100, y: 100, w: 30, h: 60, block: 16,
      stroke: { points: [{ x: 100, y: 100 }, { x: 130, y: 100 }, { x: 130, y: 160 }], width: 40 },
    });
    expect(kept).toBe(true);
    // A click pixelates the spot under it.
    const dot = draw('mosaic', [[50, 60]], false, SMEARING);
    expect(dot.el).toMatchObject({ x: 50, y: 60, w: 0, h: 0, stroke: { points: [{ x: 50, y: 60 }], width: 40 } });
    expect(dot.kept).toBe(true);
    // Shift smears a straight line from where the drag began.
    const straight = draw('mosaic', [[10, 10], [40, 30], [90, 20]], true, SMEARING).el as MosaicElement;
    expect(straight.stroke?.points).toEqual([{ x: 10, y: 10 }, { x: 90, y: 20 }]);
    expect(straight).toMatchObject({ x: 10, y: 10, w: 80, h: 10 });
    // The line is as many blocks wide whatever the block size.
    const fine = draw('mosaic', [[0, 0], [9, 9]], false, { ...SETTINGS, mosaic: { mode: 'smear', block: 6 } });
    expect((fine.el as MosaicElement).stroke?.width).toBe(15);
  });

  it('puts a spotlight on the dragged box or the ellipse inside it', () => {
    expect(draw('highlight', [[10, 10], [49, 29]]).el).toEqual({
      id: 'draft', kind: 'highlight', x: 10, y: 10, w: 40, h: 20, shape: 'rect', dim: OPACITY.initial,
    });
    const round = { ...SETTINGS, highlight: { shape: 'ellipse' as const, dim: 0.7 } };
    expect(draw('highlight', [[10, 10], [49, 29]], true, round).el).toMatchObject({
      w: 40, h: 40, shape: 'ellipse', dim: 0.7,
    });
    expect(draw('highlight', [[10, 10], [40, 11]]).kept).toBe(false);
    expect(draw('highlight', [[10, 10], [40, 40]]).kept).toBe(true);
  });

  it('has all eight tools; text and watermark are not drawn by dragging', () => {
    expect(TOOL_IDS.map((id) => drawingTool(id)?.id)).toEqual([
      'rect', 'ellipse', 'arrow', 'pen', 'mosaic', 'text', 'highlight', 'watermark',
    ]);
    expect(drawingTool(null)).toBeNull();
    expect(drawingTool('text')?.begin({ x: 0, y: 0 }, SETTINGS, 'x')).toBeNull();
    expect(drawingTool('watermark')?.begin({ x: 0, y: 0 }, SETTINGS, 'x')).toBeNull();
    expect(drawingTool('watermark')?.cursor).toBe('default');
  });

  it('lays the watermark out as its settings say, and takes it away without words', () => {
    const base: SnapshotElement[] = [rectEl(0, 0, 10, 10)];
    const style = { text: '机密', color: '#4099F7', opacity: 0.5 };
    // No words, no watermark: nothing changes.
    expect(applyWatermark(base, { ...style, text: '' }, () => 'w')).toBe(base);
    expect(applyWatermark(base, { ...style, text: '   ' }, () => 'w')).toBe(base);

    const added = applyWatermark(base, style, () => 'w');
    expect(added).toEqual([base[0], { id: 'w', kind: 'watermark', ...style }]);
    expect(findWatermark(added)?.id).toBe('w');
    expect(findWatermark(base)).toBeUndefined();
    // The same settings again change nothing; other settings change the one watermark there is.
    expect(applyWatermark(added, style, () => 'other')).toBe(added);
    const fainter = applyWatermark(added, { ...style, opacity: 0.2 }, () => 'other');
    expect(fainter).toEqual([base[0], { id: 'w', kind: 'watermark', ...style, opacity: 0.2 }]);
    expect(fainter[0]).toBe(base[0]);
    expect(applyWatermark(fainter, { ...style, text: ' ' }, () => 'other')).toEqual(base);

    expect(sameWatermark(base, [])).toBe(true);
    expect(sameWatermark(added, base)).toBe(false);
    expect(sameWatermark(added, fainter)).toBe(false);
    expect(sameWatermark(added, applyWatermark([], style, () => 'x'))).toBe(true);
  });

  it('changes the block size of pixelation and the look of a highlight', () => {
    const boxed: MosaicElement = { id: 'm', kind: 'mosaic', x: 0, y: 0, w: 40, h: 40, block: 16 };
    expect(restyleElement(boxed, { block: 16 })).toBe(boxed);
    expect(restyleElement(boxed, { width: 9, color: '#000000' })).toBe(boxed);
    expect(restyleElement(boxed, { block: 99 })).toEqual({ ...boxed, block: MOSAIC.max });
    // A smeared line stays two and a half blocks wide.
    const smeared = smearEl([[0, 0], [50, 0]], 16);
    expect(restyleElement(smeared, { block: 8 })).toMatchObject({
      block: 8, stroke: { points: smeared.stroke?.points, width: 20 },
    });

    const spot = highlightEl(0, 0, 40, 40);
    expect(restyleElement(spot, { shape: 'rect', dim: 0.5 })).toBe(spot);
    expect(restyleElement(spot, { shape: 'ellipse' })).toEqual({ ...spot, shape: 'ellipse' });
    expect(restyleElement(spot, { dim: 0.724 })).toEqual({ ...spot, dim: 0.72 });
    expect(restyleElement(spot, { block: 8, color: '#000000' })).toBe(spot);
  });

  it('starts a text at the click and sizes its box from the text', () => {
    // With 16 pt text a click at (660, 1010) opens the box at (654, 990).
    const draft = startTextDraft({ x: 660, y: 1010 }, SETTINGS.text);
    expect(draft).toEqual({ id: null, x: 654, y: 990, text: '', color: RED, fontPt: 16, fill: false });
    expect(measureTextBox('', 16, approximateMeasurer)).toEqual({ w: 12, h: 40 });

    expect(textElementFromDraft(draft, () => 'new', approximateMeasurer)).toBeNull();
    expect(textElementFromDraft({ ...draft, text: '  \n ' }, () => 'new', approximateMeasurer)).toBeNull();
    const el = textElementFromDraft({ ...draft, text: 'Abc\n文字 ' }, () => 'new', approximateMeasurer);
    // Two lines of 28; the wider one is two full-width characters: 2 x 21.33 -> 43 + 12.
    expect(el).toEqual({
      id: 'new', kind: 'text', x: 654, y: 990, w: 55, h: 68,
      text: 'Abc\n文字', color: RED, fontPt: 16, fill: false,
    });
    // Rewriting keeps the id; another size changes the box.
    expect(textElementFromDraft({ ...draft, id: 'old', text: 'x' }, () => 'new', approximateMeasurer)?.id).toBe('old');
    const bigger = restyleText(el as TextElement, { fontPt: 24, fill: true }, approximateMeasurer);
    expect(bigger).toMatchObject({ fontPt: 24, fill: true, w: 76, h: 96 });
  });
});

describe('snapshot element geometry', () => {
  it('moves every kind of element', () => {
    expect(moveElement(rectEl(10, 20, 30, 40), 5, -5)).toMatchObject({ x: 15, y: 15, w: 30, h: 40 });
    expect(moveElement(arrowEl(0, 0, 10, 10), 3, 4)).toMatchObject({ x1: 3, y1: 4, x2: 13, y2: 14 });
    const pen: PenElement = { id: 'p', kind: 'pen', points: [{ x: 1, y: 1 }, { x: 5, y: 9 }], color: RED, width: 2 };
    expect(moveElement(pen, 10, 10).points).toEqual([{ x: 11, y: 11 }, { x: 15, y: 19 }]);
    const same = rectEl(1, 2, 3, 4);
    expect(moveElement(same, 0, 0)).toBe(same);
  });

  it('keeps a moved element within reach of the selected area', () => {
    const area = rect(100, 100, 500, 400);
    const inside = rectEl(200, 200, 50, 50);
    expect(keepReachable(inside, area, 8)).toBe(inside);
    // Dragged off to the right and below: 8 px of its box stay inside.
    expect(keepReachable(rectEl(700, 900, 50, 50), area, 8)).toMatchObject({ x: 492, y: 392 });
    // Off to the left and above.
    expect(keepReachable(rectEl(0, -40, 50, 50), area, 8)).toMatchObject({ x: 58, y: 58 });
    expect(keepReachable(arrowEl(600, 150, 700, 250), area, 8)).toMatchObject({
      x1: 492, y1: 150, x2: 592, y2: 250,
    });
  });

  it('gives boxes eight handles, lines two and text none', () => {
    const handles = elementHandles(rectEl(100, 200, 80, 40));
    expect(handles.map((h) => h.id)).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
    expect(handles.find((h) => h.id === 'nw')).toMatchObject({ x: 100, y: 200 });
    expect(handles.find((h) => h.id === 'n')).toMatchObject({ x: 140, y: 200 });
    expect(handles.find((h) => h.id === 'se')).toMatchObject({ x: 180, y: 240 });
    expect(handles.find((h) => h.id === 'w')).toMatchObject({ x: 100, y: 220 });
    expect(elementHandles(arrowEl(1, 2, 30, 40))).toEqual([
      { id: 'start', x: 1, y: 2 },
      { id: 'end', x: 30, y: 40 },
    ]);
    const text: TextElement = { id: 't', kind: 'text', x: 0, y: 0, w: 50, h: 40, text: 'x', color: RED, fontPt: 16, fill: false };
    expect(elementHandles(text)).toEqual([]);
    expect(resizeElement(text, 'se', { x: 500, y: 500 })).toBe(text);
  });

  it('resizes from a handle and turns the element over when dragged past the other side', () => {
    const box = rectEl(100, 100, 80, 40);
    expect(resizeElement(box, 'se', { x: 200, y: 160 })).toMatchObject({ x: 100, y: 100, w: 100, h: 60 });
    expect(resizeElement(box, 'n', { x: 999, y: 90 })).toMatchObject({ x: 100, y: 90, w: 80, h: 50 });
    // The right edge dragged to the left of the left edge: the box flips, the left edge stays.
    expect(resizeElement(box, 'e', { x: 60, y: 0 })).toMatchObject({ x: 60, y: 100, w: 40, h: 40 });
    expect(resizeElement(box, 'nw', { x: 300, y: 300 })).toMatchObject({ x: 180, y: 140, w: 120, h: 160 });

    expect(resizeElement(arrowEl(0, 0, 10, 10), 'end', { x: 50, y: 5 })).toMatchObject({ x1: 0, y1: 0, x2: 50, y2: 5 });
    expect(resizeElement(arrowEl(0, 0, 10, 10), 'start', { x: -5, y: 5 })).toMatchObject({ x1: -5, y1: 5, x2: 10, y2: 10 });

    // A freehand line is stretched with its box, and mirrored by a flip.
    const pen: PenElement = {
      id: 'p', kind: 'pen', color: RED, width: 2,
      points: [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 20, y: 0 }],
    };
    expect(elementBounds(pen)).toEqual({ x: 0, y: 0, w: 20, h: 20 });
    expect(resizeElement(pen, 'e', { x: 40, y: 0 }).points).toEqual([
      { x: 0, y: 0 }, { x: 20, y: 20 }, { x: 40, y: 0 },
    ]);
    expect(resizeElement(pen, 'e', { x: -20, y: 0 }).points).toEqual([
      { x: 0, y: 0 }, { x: -10, y: 20 }, { x: -20, y: 0 },
    ]);
  });

  it('grabs elements by their line, not by their hollow inside', () => {
    const options = { tolerance: 4, handleRadius: 8, selectedId: null };
    const box = rectEl(100, 100, 200, 100);
    // On the top line, away from the handles: the body. The 4 px line reaches 2 px, plus tolerance.
    expect(hitTestElements([box], { x: 160, y: 100 }, options)).toEqual({ id: 'r', part: 'body' });
    expect(hitTestElements([box], { x: 160, y: 106 }, options)).toEqual({ id: 'r', part: 'body' });
    expect(hitTestElements([box], { x: 160, y: 107 }, options)).toBeNull();
    expect(hitTestElements([box], { x: 200, y: 150 }, options)).toBeNull();
    // Where a handle would be, the line is grabbed by that handle.
    expect(hitTestElements([box], { x: 102, y: 101 }, options)).toEqual({ id: 'r', part: 'nw' });
    expect(hitTestElements([box], { x: 200, y: 203 }, options)).toEqual({ id: 'r', part: 's' });

    const oval: EllipseElement = { id: 'e', kind: 'ellipse', x: 100, y: 100, w: 200, h: 100, color: RED, width: 4 };
    expect(hitTestElements([oval], { x: 200, y: 100 }, options)).toEqual({ id: 'e', part: 'n' });
    expect(hitTestElements([oval], { x: 200, y: 150 }, options)).toBeNull();
    // The corner of an ellipse's box is off its line: it is a handle only once the ellipse is selected.
    expect(hitTestElements([oval], { x: 100, y: 100 }, options)).toBeNull();
    expect(hitTestElements([oval], { x: 100, y: 100 }, { ...options, selectedId: 'e' })).toEqual({ id: 'e', part: 'nw' });

    const line = arrowEl(0, 0, 100, 0);
    expect(hitTestElements([line], { x: 50, y: 5 }, options)).toEqual({ id: 'a', part: 'body' });
    expect(hitTestElements([line], { x: 98, y: 1 }, options)).toEqual({ id: 'a', part: 'end' });
    expect(hitTestElements([line], { x: 50, y: 9 }, options)).toBeNull();

    const pen: PenElement = { id: 'p', kind: 'pen', points: [{ x: 0, y: 50 }, { x: 40, y: 50 }, { x: 40, y: 90 }], color: RED, width: 2 };
    expect(hitTestElements([pen], { x: 41, y: 60 }, options)).toEqual({ id: 'p', part: 'body' });
    // Where the line passes a handle of its box, it is grabbed by that handle.
    expect(hitTestElements([pen], { x: 42, y: 70 }, options)).toEqual({ id: 'p', part: 'e' });

    // A text is grabbed anywhere in its box. The element drawn last lies in front.
    const text: TextElement = { id: 't', kind: 'text', x: 150, y: 90, w: 60, h: 40, text: 'x', color: RED, fontPt: 16, fill: false };
    expect(hitTestElements([text], { x: 180, y: 110 }, options)).toEqual({ id: 't', part: 'body' });
    expect(hitTestElements([box, text], { x: 160, y: 100 }, options)?.id).toBe('t');
    expect(hitTestElements([text, box], { x: 160, y: 100 }, options)?.id).toBe('r');
  });

  it('moves, reshapes and grabs what the effect tools leave behind', () => {
    const options = { tolerance: 4, handleRadius: 8, selectedId: null };

    // A smeared line moves with its points, has no handles, and is grabbed anywhere on it.
    const smeared = smearEl([[100, 100], [200, 100]], 16);
    const moved = moveElement(smeared, 10, -20);
    expect(moved).toMatchObject({ x: 110, y: 80, w: 100, h: 0 });
    expect(moved.stroke?.points).toEqual([{ x: 110, y: 80 }, { x: 210, y: 80 }]);
    expect(elementHandles(smeared)).toEqual([]);
    expect(resizeElement(smeared, 'e', { x: 500, y: 0 })).toBe(smeared);
    // 20 is half its width; 4 more are tolerated.
    expect(hitTestElements([smeared], { x: 150, y: 124 }, options)).toEqual({ id: 's', part: 'body' });
    expect(hitTestElements([smeared], { x: 150, y: 125 }, options)).toBeNull();
    expect(hitTestElements([smeared], { x: 100, y: 100 }, options)).toEqual({ id: 's', part: 'body' });

    // A pixelated box and a highlight are grabbed by their edge and reshaped by eight handles.
    const boxed: MosaicElement = { id: 'm', kind: 'mosaic', x: 100, y: 100, w: 200, h: 100, block: 16 };
    expect(hitTestElements([boxed], { x: 160, y: 103 }, options)).toEqual({ id: 'm', part: 'body' });
    expect(hitTestElements([boxed], { x: 200, y: 150 }, options)).toBeNull();
    expect(elementHandles(boxed)).toHaveLength(8);
    expect(resizeElement(boxed, 'se', { x: 400, y: 300 })).toMatchObject({ x: 100, y: 100, w: 300, h: 200 });

    const spot = highlightEl(100, 100, 200, 100);
    expect(hitTestElements([spot], { x: 160, y: 96 }, options)).toEqual({ id: 'h', part: 'body' });
    expect(hitTestElements([spot], { x: 160, y: 105 }, options)).toBeNull();
    const oval = highlightEl(100, 100, 200, 100, 'ellipse');
    expect(hitTestElements([oval], { x: 200, y: 100 }, options)).toEqual({ id: 'h', part: 'n' });
    // The corner of its box is off the ellipse.
    expect(hitTestElements([oval], { x: 102, y: 102 }, options)).toBeNull();
    expect(moveElement(oval, 5, 5)).toMatchObject({ x: 105, y: 105, shape: 'ellipse' });
    expect(keepReachable(highlightEl(900, 900, 50, 50), rect(100, 100, 500, 400), 8)).toMatchObject({
      x: 492, y: 392,
    });

    // A watermark has no place: it cannot be grabbed, moved or reshaped.
    const mark: WatermarkElement = { id: 'w', kind: 'watermark', text: 'x', color: RED, opacity: 0.5 };
    expect(hitTestElements([mark], { x: 0, y: 0 }, options)).toBeNull();
    expect(moveElement(mark, 10, 10)).toBe(mark);
    expect(elementHandles(mark)).toEqual([]);
    expect(resizeElement(mark, 'se', { x: 9, y: 9 })).toBe(mark);
    expect(keepReachable(mark, rect(100, 100, 500, 400), 8)).toBe(mark);
    expect(hitTestElements([spot, mark], { x: 160, y: 100 }, options)?.id).toBe('h');
  });
});

describe('snapshot undo history', () => {
  it('steps back and forth and forgets the undone states on a new change', () => {
    let history = createHistory<string[]>([]);
    expect(canUndo(history)).toBe(false);
    history = pushHistory(history, ['a']);
    history = pushHistory(history, ['a', 'b']);
    expect(pushHistory(history, history.present)).toBe(history);
    expect(history.present).toEqual(['a', 'b']);

    history = undoHistory(history);
    expect(history.present).toEqual(['a']);
    expect(canRedo(history)).toBe(true);
    history = redoHistory(history);
    expect(history.present).toEqual(['a', 'b']);
    expect(redoHistory(history)).toBe(history);

    history = undoHistory(undoHistory(history));
    expect(history.present).toEqual([]);
    expect(undoHistory(history)).toBe(history);
    history = pushHistory(history, ['c']);
    expect(canRedo(history)).toBe(false);
    expect(history.past).toEqual([[]]);
  });

  it('keeps a bounded number of states', () => {
    let history = createHistory(0);
    for (let i = 1; i <= HISTORY_LIMIT + 50; i += 1) history = pushHistory(history, i);
    expect(history.past).toHaveLength(HISTORY_LIMIT);
    expect(history.past[0]).toBe(50);
  });
});

describe('snapshot tool settings', () => {
  it('starts every tool with its measured defaults', () => {
    expect(defaultToolSettings()).toEqual({
      rect: { color: '#EB4025', width: 4 },
      ellipse: { color: '#EB4025', width: 4 },
      arrow: { color: '#EB4025', width: 4, style: 'arrow' },
      pen: { color: '#EB4025', width: 4 },
      mosaic: { mode: 'box', block: 16 },
      text: { color: '#EB4025', fontPt: 16, fill: false },
      highlight: { shape: 'rect', dim: 0.5 },
      watermark: { text: '', color: '#EB4025', opacity: 0.5 },
    });
  });

  it('reads stored settings and replaces whatever is missing or out of range', () => {
    expect(sanitizeToolSettings(null)).toEqual(defaultToolSettings());
    expect(sanitizeToolSettings('nonsense')).toEqual(defaultToolSettings());
    const stored = {
      rect: { color: '#4099f7', width: 12 },
      ellipse: { color: '#123456', width: 99 },
      arrow: { color: '#000000', width: 1.4, style: 'wave' },
      pen: { width: -3 },
      mosaic: { mode: 'smear', block: 99 },
      text: { color: '#FFFFFF', fontPt: 36, fill: true },
      highlight: { shape: 'ellipse', dim: 0.333 },
      watermark: { text: '仅供内部使用，请勿外传，违者必究。超出', color: '#000000', opacity: 7 },
      unknown: { whatever: 1 },
    };
    expect(sanitizeToolSettings(stored)).toEqual({
      rect: { color: '#4099F7', width: 12 },
      ellipse: { color: '#EB4025', width: 24 },
      arrow: { color: '#000000', width: 1, style: 'wave' },
      pen: { color: '#EB4025', width: 1 },
      mosaic: { mode: 'smear', block: 36 },
      text: { color: '#FFFFFF', fontPt: 36, fill: true },
      highlight: { shape: 'ellipse', dim: 0.33 },
      // Sixteen characters are kept.
      watermark: { text: '仅供内部使用，请勿外传，违者必究', color: '#000000', opacity: 1 },
    });
    expect(
      sanitizeToolSettings({
        arrow: { style: 'zigzag' },
        text: { fontPt: 17, fill: 'yes' },
        mosaic: { mode: 'pattern', block: '8' },
        highlight: { shape: 'star', dim: null },
        watermark: { text: 7, color: 'red', opacity: 'half' },
      }),
    ).toEqual(defaultToolSettings());
  });

  it('keeps opacities on the grid of the slider and watermarks to one short line', () => {
    // The slider covers the full opacity range; one wheel notch changes it by 1 %.
    expect([0, 0.1, 0.333, 0.5, 0.726, 0.9, 1, 7, -4].map(clampOpacity)).toEqual([
      0, 0.1, 0.33, 0.5, 0.73, 0.9, 1, 1, 0,
    ]);
    expect(clampOpacity(Number.NaN)).toBe(OPACITY.initial);
    // Every step of the slider is a value of its own, written without binary noise.
    const steps = Array.from({ length: 101 }, (_, i) => clampOpacity(OPACITY.min + i * OPACITY.step));
    expect(new Set(steps).size).toBe(101);
    expect(steps[57]).toBe(0.57);
    expect(steps[100]).toBe(OPACITY.max);

    expect(clampWatermarkText('a\nb\tc')).toBe('a b c');
    expect(clampWatermarkText('x'.repeat(40))).toBe('x'.repeat(WATERMARK.maxChars));
    // A character outside the basic plane counts once.
    expect(Array.from(clampWatermarkText('😀'.repeat(20)))).toHaveLength(16);
  });

  it('changes one tool at a time and ignores what the tool has no setting for', () => {
    const base = defaultToolSettings();
    const next = changeToolSettings(base, 'mosaic', { mode: 'smear', width: 9, color: '#000000' });
    expect(next.mosaic).toEqual({ mode: 'smear', block: 16 });
    expect(next.rect).toBe(base.rect);
    expect(changeToolSettings(base, 'mosaic', { block: 2 }).mosaic).toEqual({ mode: 'box', block: MOSAIC.min });
    expect(changeToolSettings(base, 'highlight', { dim: 0.864, shape: 'ellipse' }).highlight).toEqual({
      shape: 'ellipse', dim: 0.86,
    });
    expect(
      changeToolSettings(base, 'watermark', { text: '内部资料\n请勿外传', opacity: 0.3 }).watermark,
    ).toEqual({ text: '内部资料 请勿外传', color: '#EB4025', opacity: 0.3 });
    // A field that is not given keeps its value.
    expect(changeToolSettings(next, 'mosaic', { block: undefined }).mosaic).toEqual(next.mosaic);
  });
});

describe('snapshot toolbar layout', () => {
  it('spaces fourteen buttons 40 apart with two separators in 620', () => {
    expect(TOOLBAR_LAYOUT.buttons.map((b) => [b.id, b.center])).toEqual([
      ['rect', 45.5], ['ellipse', 85.5], ['arrow', 125.5], ['pen', 165.5],
      ['mosaic', 205.5], ['text', 245.5], ['highlight', 285.5], ['watermark', 325.5],
      ['pin', 379.5], ['scroll', 419.5],
      ['undo', 473.5], ['save', 513.5], ['exit', 553.5], ['copy', 593.5],
    ]);
    expect(TOOLBAR_LAYOUT.separators).toEqual([352.5, 446.5]);
    const last = TOOLBAR_LAYOUT.buttons[TOOLBAR_LAYOUT.buttons.length - 1];
    expect(last.center + TOOLBAR.pitch / 2 + 6.5).toBe(TOOLBAR.width);
  });

  it('gives the tools Ctrl+1 to Ctrl+8 and the actions their own shortcuts', () => {
    const shortcut = (id: string) => TOOLBAR_LAYOUT.buttons.find((b) => b.id === id)?.shortcut;
    expect(shortcut('rect')).toEqual(['Ctrl', '1']);
    expect(shortcut('watermark')).toEqual(['Ctrl', '8']);
    expect(shortcut('pin')).toEqual(['Ctrl', 'T']);
    expect(shortcut('scroll')).toBeNull();
    expect(shortcut('undo')).toEqual(['Ctrl', 'Z']);
    expect(shortcut('exit')).toEqual(['Esc']);
    expect(toolDigit('mosaic')).toBe(5);
    expect(toolForDigit(3)).toBe('arrow');
    expect(toolForDigit(9)).toBeNull();
    expect(toolForDigit(0)).toBeNull();
  });

  it('lays out the settings bars as measured: 406, 502 and 412 wide', () => {
    expect(secondaryBarLayout('rect')).toEqual({
      width: 406,
      controls: [
        { kind: 'thickness', x: 12 },
        { kind: 'separator', x: 128 },
        { kind: 'swatches', x: 146 },
      ],
    });
    expect(secondaryBarLayout('pen')).toEqual(secondaryBarLayout('ellipse'));
    expect(secondaryBarLayout('arrow')).toMatchObject({ width: 502 });
    expect(secondaryBarLayout('arrow').controls.map((c) => [c.kind, c.x])).toEqual([
      ['thickness', 12], ['separator', 128], ['arrowStyle', 146], ['separator', 224], ['swatches', 242],
    ]);
    expect(secondaryBarLayout('text').controls.map((c) => [c.kind, c.x])).toEqual([
      ['fill', 12], ['fontSize', 56], ['separator', 134], ['swatches', 152],
    ]);
    expect(secondaryBarLayout('text').width).toBe(412);
  });

  it('lays out the bars of the effect tools: 254 and 652 wide as measured, 242 for pixelation', () => {
    const controls = (tool: Parameters<typeof secondaryBarLayout>[0], labelWidth?: number) =>
      secondaryBarLayout(tool, labelWidth).controls.map((c) => [c.kind, c.x]);
    // The bar ends after the two mode buttons.
    expect(controls('mosaic')).toEqual([['block', 12], ['separator', 128], ['mosaicMode', 146]]);
    expect(secondaryBarLayout('mosaic').width).toBe(242);

    expect(controls('highlight')).toEqual([
      ['highlightShape', 11.5], ['separator', 96], ['opacityLabel', 114], ['opacity', 168],
    ]);
    expect(secondaryBarLayout('highlight').width).toBe(254);
    expect(controls('watermark')).toEqual([
      ['watermarkText', 12], ['separator', 228], ['opacityLabel', 246], ['opacity', 300],
      ['separator', 374], ['swatches', 392],
    ]);
    expect(secondaryBarLayout('watermark').width).toBe(652);

    // A longer word in front of the slider pushes what follows it to the right.
    expect(controls('highlight', 69.3)).toEqual([
      ['highlightShape', 11.5], ['separator', 96], ['opacityLabel', 114], ['opacity', 196],
    ]);
    expect(secondaryBarLayout('highlight', 69.3).width).toBe(282);
    expect(controls('watermark', 69.3).slice(3)).toEqual([
      ['opacity', 328], ['separator', 402], ['swatches', 420],
    ]);
    expect(secondaryBarLayout('watermark', 69.3).width).toBe(680);
    // The other bars have no such word.
    expect(secondaryBarLayout('rect', 69.3)).toEqual(secondaryBarLayout('rect'));
  });
});

describe('snapshot bar placement', () => {
  const PRIMARY: StageMonitor = { rect: rect(0, 0, 1920, 1080), scale: 1.5, primary: true };
  const SECONDARY: StageMonitor = { rect: rect(1920, 0, 4480, 1440), scale: 1, primary: false };
  const MONITORS = [PRIMARY, SECONDARY];
  const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });

  it('hangs the toolbar below the selection, or above it when there is no room below', () => {
    // At 100 % the toolbar is 620 pixels wide and follows the selection's right edge.
    const below = placeToolbar(rect(2401, 821, 3051, 1081), MONITORS);
    expect(below).toMatchObject({ side: 'below', box: box(2430, 1086, 620, 40) });
    expect(below.monitor).toBe(SECONDARY);
    const above = placeToolbar(rect(2401, 821, 3019, 1439), MONITORS);
    expect(above).toMatchObject({ side: 'above', box: box(2398, 775, 620, 40) });
  });

  it('moves the toolbar into the selection when neither side has room and keeps it on the monitor', () => {
    const whole = placeToolbar(SECONDARY.rect, MONITORS);
    expect(whole).toMatchObject({ side: 'inside', box: box(3859, 1394, 620, 40) });
    // A narrow selection at the left edge: the toolbar may not leave the monitor.
    expect(placeToolbar(rect(1930, 100, 2100, 300), MONITORS).box).toEqual(box(1920, 305, 620, 40));
  });

  it('scales the toolbar with the monitor but not its one-pixel inset', () => {
    const placed = placeToolbar(rect(900, 300, 1881, 641), MONITORS);
    expect(placed).toMatchObject({ side: 'below', box: box(950, 648, 930, 60) });
    expect(placed.monitor).toBe(PRIMARY);
    // The settings bar: 9 below, 406 x 1.5 wide.
    expect(placeSecondaryBar(placed, 406)).toEqual(box(950, 717, 609, 60));
  });

  it('puts the settings bar on the far side of the toolbar, or the near side without room', () => {
    const below = placeToolbar(rect(2401, 821, 3051, 1081), MONITORS);
    expect(placeSecondaryBar(below, 406)).toEqual(box(2430, 1132, 406, 40));
    const above = placeToolbar(rect(2401, 821, 3019, 1439), MONITORS);
    expect(placeSecondaryBar(above, 406)).toEqual(box(2398, 729, 406, 40));
    // Toolbar below with 10 px left under it: the settings go between toolbar and selection.
    const tight = placeToolbar(rect(2401, 821, 3051, 1385), MONITORS);
    expect(tight).toMatchObject({ side: 'below', box: box(2430, 1390, 620, 40) });
    expect(placeSecondaryBar(tight, 406)).toEqual(box(2430, 1344, 406, 40));
    // Toolbar above with no room over it: the settings go under the toolbar.
    const low = placeToolbar(rect(2401, 60, 3019, 1439), MONITORS);
    expect(low).toMatchObject({ side: 'above', box: box(2398, 14, 620, 40) });
    expect(placeSecondaryBar(low, 502)).toEqual(box(2398, 60, 502, 40));
    // A wide settings bar at the right edge stays on the monitor.
    const edge = placeToolbar(rect(4300, 100, 4480, 300), MONITORS);
    expect(placeSecondaryBar(edge, 502).left).toBe(edge.box.left);
  });

  it('moves the size label into the selection instead of under a bar', () => {
    const selection = rect(2401, 821, 3019, 1439);
    const toolbar = placeToolbar(selection, MONITORS);
    expect(placeSizeLabel(selection, SECONDARY)).toMatchObject({ top: 789, inside: false });
    expect(placeSizeLabel(selection, SECONDARY, [toolbar.box])).toMatchObject({
      left: 2407, top: 827, inside: true,
    });
    // A bar somewhere else changes nothing.
    expect(placeSizeLabel(selection, SECONDARY, [box(3500, 775, 620, 40)])).toMatchObject({ inside: false });
  });
});

describe('snapshot shapes', () => {
  const path = (el: SnapshotElement, index = 0) => toSvgPath(elementPaints(el)[index].path);

  it('draws a rectangle with round corners of radius 5 that shrink with the box', () => {
    const paints = elementPaints(rectEl(10, 20, 100, 60));
    expect(paints).toHaveLength(1);
    expect(paints[0].stroke).toEqual({ color: RED, width: 4 });
    expect(paints[0].fill).toBeUndefined();
    expect(path(rectEl(10, 20, 100, 60))).toBe(
      'M15 20L105 20C107.76 20 110 22.24 110 25L110 75C110 77.76 107.76 80 105 80' +
        'L15 80C12.24 80 10 77.76 10 75L10 25C10 22.24 12.24 20 15 20Z',
    );
    // A box 4 high has corners of radius 2; a box of no height is a line.
    expect(path(rectEl(0, 0, 100, 4)).startsWith('M2 0L98 0')).toBe(true);
    expect(path(rectEl(0, 0, 100, 0))).toBe('M0 0L100 0L100 0L0 0Z');
  });

  it('draws an ellipse through the middles of its box sides', () => {
    const oval: EllipseElement = { id: 'e', kind: 'ellipse', x: 0, y: 0, w: 200, h: 100, color: RED, width: 4 };
    const commands = elementPaints(oval)[0].path;
    expect(commands[0]).toEqual(['M', 200, 50]);
    expect(commands.filter((c) => c[0] === 'C').map((c) => [c[5], c[6]])).toEqual([
      [100, 100], [0, 50], [100, 0], [200, 50],
    ]);
  });

  it('draws the default arrow as measured: a 4 px line with a 16 by 16 swept-back head', () => {
    expect(arrowHeadSize(4)).toEqual({ length: 16, half: 8, neck: 16 * (5 / 6) });
    // Thin lines keep a head that can be seen.
    expect(arrowHeadSize(1).length).toBe(10);
    const [shaft, head] = elementPaints(arrowEl(0, 0, 100, 0));
    expect(shaft.stroke).toEqual({ color: RED, width: 4 });
    expect(toSvgPath(shaft.path)).toBe('M0 0L86.67 0');
    expect(head.fill).toBe(RED);
    expect(head.stroke).toBeUndefined();
    expect(toSvgPath(head.path)).toBe('M100 0L84 8L86.67 2L86.67 -2L84 -8Z');
    // An arrow shorter than its head gets a smaller head and still ends at the tip.
    const [, small] = elementPaints(arrowEl(0, 0, 8, 0));
    expect(toSvgPath(small.path)).toBe('M8 0L0 4L1.33 1L1.33 -1L0 -4Z');
    // A diagonal one: the head is turned with the line.
    const [, turned] = elementPaints(arrowEl(815, 925, 935, 835));
    expect(turned.path[0]).toEqual(['M', 935, 835]);
    expect(turned.path[1][1]).toBeCloseTo(935 - 0.8 * 16 + 0.6 * 8, 5);
    expect(turned.path[1][2]).toBeCloseTo(835 + 0.6 * 16 + 0.8 * 8, 5);
  });

  it('draws the other arrow styles from tail to tip', () => {
    expect(elementPaints(arrowEl(0, 0, 100, 0, 'line'))).toEqual([
      { path: [['M', 0, 0], ['L', 100, 0]], stroke: { color: RED, width: 4 } },
    ]);

    const [wave] = elementPaints(arrowEl(0, 0, 100, 0, 'wave'));
    expect(wave.stroke).toEqual({ color: RED, width: 4 });
    expect(wave.path[0]).toEqual(['M', 0, 0]);
    const curves = wave.path.filter((c) => c[0] === 'C') as Extract<PathCommand, ['C', ...number[]]>[];
    // Eight half waves of 12.5, each ending on the axis and bulging to alternating sides.
    expect(curves).toHaveLength(8);
    expect(curves.map((c) => [Math.round(c[5] * 10) / 10, c[6]])).toEqual(
      [12.5, 25, 37.5, 50, 62.5, 75, 87.5, 100].map((x) => [x, 0]),
    );
    expect(curves.map((c) => Math.sign(c[2]))).toEqual([1, -1, 1, -1, 1, -1, 1, -1]);

    const [bold, ...rest] = elementPaints(arrowEl(0, 0, 100, 0, 'bold'));
    expect(rest).toHaveLength(0);
    expect(bold.fill).toBe(RED);
    expect(bold.stroke).toBeUndefined();
    // Tip, barb, neck, the narrow tail, and back on the other side.
    expect(toSvgPath(bold.path)).toBe('M100 0L80 11L84 3.6L0 0.67L0 -0.67L84 -3.6L80 -11Z');

    // A line of no length is a dot in every style.
    expect(elementPaints(arrowEl(5, 5, 5, 5, 'bold'))[0].stroke).toEqual({ color: RED, width: 4 });
  });

  it('draws freehand lines through their points and a block behind filled text', () => {
    const pen: PenElement = { id: 'p', kind: 'pen', points: [{ x: 1, y: 2 }, { x: 30, y: 40 }], color: RED, width: 6 };
    expect(path(pen)).toBe('M1 2L30 40');
    expect(path({ ...pen, points: [{ x: 7, y: 7 }] })).toBe('M7 7L7 7');
    expect(elementPaints({ ...pen, points: [] })).toEqual([]);

    const text: TextElement = { id: 't', kind: 'text', x: 10, y: 10, w: 80, h: 40, text: 'x', color: RED, fontPt: 16, fill: false };
    expect(elementPaints(text)).toEqual([]);
    const [block] = elementPaints({ ...text, fill: true });
    expect(block.fill).toBe(RED);
    expect(toSvgPath(block.path).startsWith('M14 10L86 10')).toBe(true);
    expect(elementPaints({ id: 'm', kind: 'mosaic', x: 0, y: 0, w: 9, h: 9, block: 4 })).toEqual([]);
    // Neither have a highlight and a watermark: they change the picture as a whole.
    expect(elementPaints(highlightEl(0, 0, 9, 9, 'ellipse'))).toEqual([]);
    expect(elementPaints({ id: 'w', kind: 'watermark', text: 'x', color: RED, opacity: 0.5 })).toEqual([]);
  });

  it('draws a paint onto a canvas with the same commands', () => {
    const calls: unknown[][] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (target, prop: string) =>
        prop in target ? target[prop] : (...args: unknown[]) => void calls.push([prop, ...args]),
      set: (target, prop: string, value) => {
        target[prop] = value;
        calls.push([`${prop}=`, value]);
        return true;
      },
    });
    const [shaft, head] = elementPaints(arrowEl(0, 0, 100, 0));
    drawPaint(ctx as never, shaft);
    drawPaint(ctx as never, head);
    expect(calls).toEqual([
      ['beginPath'], ['moveTo', 0, 0], ['lineTo', 100 - 16 * (5 / 6), 0],
      ['strokeStyle=', RED], ['lineWidth=', 4], ['lineCap=', 'round'], ['lineJoin=', 'round'], ['stroke'],
      ['beginPath'], ['moveTo', 100, 0], ['lineTo', 84, 8],
      ['lineTo', 100 - 16 * (5 / 6), 2], ['lineTo', 100 - 16 * (5 / 6), -2], ['lineTo', 84, -8],
      ['closePath'], ['fillStyle=', RED], ['fill'],
    ]);
  });
});

describe('snapshot text layout', () => {
  it('sizes 16 pt text as measured: 21.33 px letters on 28 px lines in a 40 px box', () => {
    const geometry = textGeometry(16, approximateMeasurer);
    expect(geometry.fontPx).toBe(21.33);
    expect(geometry.font.startsWith('21.33px ')).toBe(true);
    expect(geometry.lineHeight).toBe(28);
    // Ascent 23 and descent 6 are one more than the line: the font sits half a pixel high.
    expect(geometry.baseline).toBe(6 + 22);
    expect(textGeometry(8, approximateMeasurer)).toMatchObject({ fontPx: 10.67, lineHeight: 14 });
    expect(textGeometry(72, approximateMeasurer)).toMatchObject({ fontPx: 96, lineHeight: 126 });
    expect(textBoxOrigin({ x: 660, y: 1010 }, 16)).toEqual({ x: 654, y: 990 });
    expect(textBoxOrigin({ x: 100, y: 100 }, 72)).toEqual({ x: 94, y: 31 });
  });

  it('writes on a filled box in white, or in black where white would not read', () => {
    expect(textInkColor('#EB4025', false)).toBe('#EB4025');
    expect(PALETTE.map((color) => textInkColor(color, true))).toEqual([
      '#FFFFFF', '#000000', '#FFFFFF', '#FFFFFF', '#000000', '#FFFFFF', '#FFFFFF',
    ]);
  });
});

/** A picture whose pixel (x, y) is the gray `value(x, y)`. */
function grayImage(width: number, height: number, value: (x: number, y: number) => number): RasterSource {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      rgba[idx] = rgba[idx + 1] = rgba[idx + 2] = value(x, y);
      rgba[idx + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function grayAt(image: { width: number; rgba: Uint8ClampedArray }, x: number, y: number): number {
  return image.rgba[(y * image.width + x) * 4];
}

/** The average gray of the square block of `size` pixels whose corner is at `(x0, y0)`. */
function blockMean(image: RasterSource, x0: number, y0: number, size: number): number {
  let sum = 0;
  for (let y = y0; y < y0 + size; y += 1) {
    for (let x = x0; x < x0 + size; x += 1) sum += grayAt(image, x, y);
  }
  return Math.round(sum / (size * size));
}

/** Stands in for a canvas: records every call and every value set. */
function recordingContext(): { ctx: never; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, prop: string) =>
      prop in target ? target[prop] : (...args: unknown[]) => void calls.push([prop, ...args]),
    set: (target, prop: string, value) => {
      target[prop] = value;
      calls.push([`${prop}=`, value]);
      return true;
    },
  });
  return { ctx: ctx as never, calls };
}

describe('snapshot picture composition', () => {
  const halves = grayImage(8, 8, (x) => (x < 4 ? 0 : 200));

  it('cuts the selected part out of the capture unchanged', () => {
    const numbered = grayImage(6, 4, (x, y) => y * 10 + x);
    const cut = composeRaster(numbered, [], rect(2, 1, 5, 3));
    expect([cut.width, cut.height]).toEqual([3, 2]);
    expect(Array.from(cut.rgba).filter((_, i) => i % 4 === 0)).toEqual([12, 13, 14, 22, 23, 24]);
    // A selection reaching beyond the picture is cut at its edge.
    expect(composeRaster(numbered, [], rect(4, 2, 99, 99))).toMatchObject({ width: 2, height: 2, rect: rect(4, 2, 6, 4) });
  });

  it('pixelates a region into blocks of the average color', () => {
    const all = composeRaster(halves, [{ x: 0, y: 0, w: 8, h: 8, block: 8 }], rect(0, 0, 8, 8));
    expect(grayAt(all, 0, 0)).toBe(100);
    expect(grayAt(all, 7, 7)).toBe(100);
    // Blocks of 4 fall on the two halves: nothing changes.
    const fine = composeRaster(halves, [{ x: 0, y: 0, w: 8, h: 8, block: 4 }], rect(0, 0, 8, 8));
    expect([grayAt(fine, 3, 0), grayAt(fine, 4, 0)]).toEqual([0, 200]);
    // A region starting at x = 2 counts its blocks from there: 2..5 mixes both halves.
    const shifted = composeRaster(halves, [{ x: 2, y: 0, w: 6, h: 4, block: 4 }], rect(0, 0, 8, 8));
    expect([0, 1, 2, 5, 6, 7].map((x) => grayAt(shifted, x, 0))).toEqual([0, 0, 100, 100, 200, 200]);
    expect(grayAt(shifted, 2, 4)).toBe(0);
    // Transparent stays out of it: alpha is averaged like a color.
    expect(all.rgba[3]).toBe(255);
  });

  it('gives the same pixels whichever part of the picture is asked for', () => {
    const noisy = grayImage(40, 30, (x, y) => (x * 37 + y * 91 + ((x * y) % 13) * 17) % 256);
    const regions = [
      { x: 3, y: 2, w: 21, h: 17, block: 5 },
      { x: 15, y: 10, w: 20, h: 15, block: 7 },
    ];
    const whole = composeRaster(noisy, regions, rect(0, 0, 40, 30));
    const part = composeRaster(noisy, regions, rect(11, 7, 29, 23));
    for (let y = 7; y < 23; y += 1) {
      for (let x = 11; x < 29; x += 1) {
        expect(grayAt(part, x - 11, y - 7), `pixel ${x},${y}`).toBe(grayAt(whole, x, y));
      }
    }
    // Where the regions overlap the later one shows, computed from the original picture.
    const second = composeRaster(noisy, [regions[1]], rect(0, 0, 40, 30));
    expect(grayAt(whole, 20, 14)).toBe(grayAt(second, 20, 14));
    expect(grayAt(whole, 5, 5)).not.toBe(grayAt(noisy, 5, 5));
  });

  it('collects the pixelated regions of the elements', () => {
    const elements: SnapshotElement[] = [
      rectEl(0, 0, 10, 10),
      { id: 'm1', kind: 'mosaic', x: 5, y: 6, w: 20, h: 10, block: 16 },
      highlightEl(0, 0, 5, 5),
      { id: 'm2', kind: 'mosaic', x: 40, y: 2, w: 8, h: 30, block: 16 },
    ];
    expect(mosaicRegions(elements)).toEqual([
      { x: 5, y: 6, w: 20, h: 10, block: 16 },
      { x: 40, y: 2, w: 8, h: 30, block: 16 },
    ]);
    expect(regionsBounds(mosaicRegions(elements))).toEqual(rect(5, 2, 48, 32));
    expect(regionsBounds([])).toBeNull();
    // A smeared line may change whole blocks around it: half its width and a block further.
    const smeared = smearEl([[60, 60], [90, 60]], 4);
    const [region] = mosaicRegions([smeared]);
    expect(region.stroke).toBe(smeared.stroke);
    expect(regionRect(region)).toEqual(rect(51, 51, 100, 70));
    expect(regionsBounds(mosaicRegions([...elements, smeared]))).toEqual(rect(5, 2, 100, 70));
  });

  it('pixelates only the blocks along a smeared line, counted from its first point', () => {
    const noisy = grayImage(48, 32, (x, y) => (x * 37 + y * 91 + ((x * y) % 13) * 17) % 256);
    const whole = rect(0, 0, 48, 32);
    const line: MosaicRegion = {
      x: 10, y: 10, w: 20, h: 0, block: 4,
      stroke: { points: [{ x: 10, y: 10 }, { x: 30, y: 10 }], width: 10 },
    };
    const out = composeRaster(noisy, [line], whole);
    // The blocks of 4 whose middle is within 5 of the line cover x 6..33 and y 6..13.
    for (let y = 0; y < 32; y += 1) {
      for (let x = 0; x < 48; x += 1) {
        const onLine = x >= 6 && x < 34 && y >= 6 && y < 14;
        const expected = onLine
          ? blockMean(noisy, 6 + Math.floor((x - 6) / 4) * 4, 6 + Math.floor((y - 6) / 4) * 4, 4)
          : grayAt(noisy, x, y);
        expect(grayAt(out, x, y), `pixel ${x},${y}`).toBe(expected);
      }
    }

    // A line that grows leaves what it pixelated before as it is: its grid stays where it began.
    const longer: MosaicRegion = {
      ...line, h: 15,
      stroke: { points: [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 25 }], width: 10 },
    };
    const grown = composeRaster(noisy, [longer], whole);
    for (let y = 6; y < 14; y += 1) {
      for (let x = 6; x < 34; x += 1) {
        expect(grayAt(grown, x, y), `pixel ${x},${y}`).toBe(grayAt(out, x, y));
      }
    }
    expect(grayAt(grown, 30, 24)).toBe(blockMean(noisy, 30, 22, 4));
    expect(grayAt(grown, 20, 24)).toBe(grayAt(noisy, 20, 24));

    // As with boxes, any part of the picture can be asked for.
    const part = composeRaster(noisy, [longer], rect(9, 7, 33, 27));
    for (let y = 7; y < 27; y += 1) {
      for (let x = 9; x < 33; x += 1) {
        expect(grayAt(part, x - 9, y - 7), `pixel ${x},${y}`).toBe(grayAt(grown, x, y));
      }
    }

    // A click leaves a dot: the blocks around the point.
    const dot: MosaicRegion = { x: 24, y: 16, w: 0, h: 0, block: 4, stroke: { points: [{ x: 24, y: 16 }], width: 10 } };
    const dotted = composeRaster(noisy, [dot], whole);
    expect(grayAt(dotted, 24, 16)).toBe(blockMean(noisy, 24, 16, 4));
    expect(grayAt(dotted, 23, 15)).toBe(blockMean(noisy, 20, 12, 4));
    expect(grayAt(dotted, 32, 16)).toBe(grayAt(noisy, 32, 16));
  });

  it('darkens everything around the highlighted areas', () => {
    const flat = () => grayImage(8, 8, () => 200);
    const everything = rect(0, 0, 8, 8);
    expect(dimLayer([rectEl(0, 0, 4, 4)])).toBeNull();
    const layer = dimLayer([rectEl(0, 0, 4, 4), highlightEl(2, 2, 4, 4)]);
    expect(layer).toEqual({ dim: 0.5, holes: [{ shape: 'rect', box: { x: 2, y: 2, w: 4, h: 4 } }] });
    if (!layer) throw new Error('no dark layer');

    const image = flat();
    applyDimLayer(image.rgba, everything, layer);
    expect([0, 1, 2, 5, 6, 7].map((x) => grayAt(image, x, 3))).toEqual([100, 100, 200, 200, 100, 100]);
    expect([1, 2, 5, 6].map((y) => grayAt(image, 3, y))).toEqual([100, 200, 200, 100]);
    // The picture stays opaque.
    expect(image.rgba[3]).toBe(255);

    // A buffer that shows a part of the picture is darkened as that part.
    const part = grayImage(4, 4, () => 200);
    applyDimLayer(part.rgba, rect(4, 4, 8, 8), layer);
    expect([0, 1, 2, 3].map((x) => grayAt(part, x, 0))).toEqual([200, 200, 100, 100]);
    expect(grayAt(part, 0, 2)).toBe(100);

    // All highlights share the layer: each lights its area, the last one says how dark it is.
    const two = dimLayer([highlightEl(0, 0, 2, 2, 'rect', 0.3, 'a'), highlightEl(6, 6, 2, 2, 'rect', 0.8, 'b')]);
    if (!two) throw new Error('no dark layer');
    expect(two.dim).toBe(0.8);
    const both = flat();
    applyDimLayer(both.rgba, everything, two);
    expect([grayAt(both, 0, 0), grayAt(both, 7, 7), grayAt(both, 4, 4)]).toEqual([200, 200, 40]);
  });

  it('lights an ellipse with a smooth edge', () => {
    const layer = dimLayer([highlightEl(0, 0, 8, 8, 'ellipse')]);
    if (!layer) throw new Error('no dark layer');
    const image = grayImage(8, 8, () => 200);
    applyDimLayer(image.rgba, rect(0, 0, 8, 8), layer);
    // Lit in the middle and where it touches the sides of its box, dark in the corners.
    expect([grayAt(image, 4, 4), grayAt(image, 0, 3), grayAt(image, 3, 7)]).toEqual([200, 200, 200]);
    expect([grayAt(image, 0, 0), grayAt(image, 7, 0), grayAt(image, 7, 7)]).toEqual([100, 100, 100]);
    // A pixel the edge crosses is lit by the part of it inside: 3 of 16 samples here.
    expect([grayAt(image, 0, 1), grayAt(image, 1, 0), grayAt(image, 7, 1), grayAt(image, 6, 7)]).toEqual([
      119, 119, 119, 119,
    ]);
  });

  it('exports the cut with its pixelated regions and highlights; shapes need a canvas', () => {
    const out = compositeSnapshot(halves, rect(2, 0, 8, 4), [
      { id: 'm', kind: 'mosaic', x: 2, y: 0, w: 6, h: 4, block: 4 },
      rectEl(3, 1, 2, 2),
    ]);
    expect([out.width, out.height]).toEqual([6, 4]);
    expect([0, 3, 4, 5].map((x) => grayAt(out, x, 0))).toEqual([100, 100, 200, 200]);
    // A highlight darkens what is around it, pixelation included.
    const lit = compositeSnapshot(halves, rect(2, 0, 8, 4), [
      { id: 'm', kind: 'mosaic', x: 2, y: 0, w: 6, h: 4, block: 4 },
      highlightEl(2, 0, 2, 4),
    ]);
    expect([0, 1, 2, 3, 4, 5].map((x) => grayAt(lit, x, 0))).toEqual([100, 100, 50, 50, 100, 100]);
  });

  it('names a saved file after the product and the local time', () => {
    expect(defaultSnapshotFileName(new Date(2026, 11, 9, 9, 35, 39))).toBe(
      'OmniView_20261209_093539.png',
    );
    expect(defaultSnapshotFileName(new Date(2027, 0, 2, 0, 0, 5))).toBe(
      'OmniView_20270102_000005.png',
    );
  });

  it('draws the elements onto the export with the shapes shown on screen', () => {
    const { ctx, calls } = recordingContext();
    const text: TextElement = {
      id: 't', kind: 'text', x: 100, y: 200, w: 70, h: 68, text: 'ab\ncd', color: '#FFCC00', fontPt: 16, fill: true,
    };
    drawElements(
      ctx,
      [{ id: 'm', kind: 'mosaic', x: 0, y: 0, w: 9, h: 9, block: 4 }, highlightEl(0, 0, 50, 50), text],
      rect(0, 0, 400, 400),
      approximateMeasurer,
    );
    const names = calls.map((c) => c[0]);
    // Nothing for the pixelated region and the highlight; then the block, then the letters on it in black.
    expect(names.slice(0, 2)).toEqual(['beginPath', 'moveTo']);
    expect(calls).toContainEqual(['fillStyle=', '#FFCC00']);
    const afterBlock = calls.slice(names.indexOf('fill') + 1);
    expect(afterBlock).toEqual([
      ['font=', textGeometry(16, approximateMeasurer).font],
      ['textBaseline=', 'alphabetic'],
      ['fillStyle=', '#000000'],
      ['fillText', 'ab', 106, 228],
      ['fillText', 'cd', 106, 256],
    ]);
  });
});

describe('snapshot watermark', () => {
  const mark: WatermarkElement = { id: 'w', kind: 'watermark', text: '水印字', color: '#4099F7', opacity: 0.5 };
  // Three full-width characters of 24 px are 72 long; turned by 30 degrees, a box 72 by 30
  // takes up 77.35 by 61.98.
  const BOX = { w: 72 * Math.cos(Math.PI / 6) + 15, h: 36 + 30 * Math.cos(Math.PI / 6) };
  const xsOf = (centers: { x: number }[]) => [...new Set(centers.map((c) => Math.round(c.x * 100) / 100))];
  const ysOf = (centers: { y: number }[]) => [...new Set(centers.map((c) => Math.round(c.y * 100) / 100))];

  it('tiles three characters every 237 by 222 pixels, rising to the right by 30 degrees', () => {
    const layout = watermarkLayout(mark, rect(0, 0, 600, 400), approximateMeasurer);
    expect(layout).toMatchObject({
      text: '水印字', color: '#4099F7', opacity: 0.5, startX: -36, fontPx: 24, fontWeight: 700,
    });
    expect(layout.font.startsWith('700 24px ')).toBe(true);
    expect((layout.angle * 180) / Math.PI).toBeCloseTo(30, 10);
    expect(layout.baselineY).toBeCloseTo(9.6, 6);
    // Every copy sits at the bottom of a square as wide as its box; the first square starts 20
    // in and 10.5 down from the corner of the area. The others follow every 237 across and
    // every 222 down.
    expect(layout.centers).toHaveLength(6);
    expect(layout.centers[0].x).toBeCloseTo(20 + BOX.w / 2, 6);
    expect(layout.centers[0].y).toBeCloseTo(10.5 + BOX.w - BOX.h / 2, 6);
    expect(xsOf(layout.centers)).toEqual([58.68, 295.68, 532.68]);
    expect(ysOf(layout.centers)).toEqual([56.86, 278.86]);
    // The tiling belongs to the area: it moves with it.
    const moved = watermarkLayout(mark, rect(1000, 500, 1600, 900), approximateMeasurer);
    expect(moved.centers[0].x).toBeCloseTo(1020 + BOX.w / 2, 6);
    expect(moved.centers[0].y).toBeCloseTo(510.5 + BOX.w - BOX.h / 2, 6);
  });

  it('spaces longer words further apart and keeps the copies that begin inside the area', () => {
    // Six characters are 144 long: they repeat every 300 and 258,
    // and the middle of the first copy lies 89 in and 101.5 down.
    const six = watermarkLayout({ ...mark, text: '水印水印水印' }, rect(0, 0, 1200, 800), approximateMeasurer);
    expect(xsOf(six.centers)).toEqual([89.85, 389.85, 689.85, 989.85]);
    expect(ysOf(six.centers)).toEqual([101.22, 359.22, 617.22]);

    // Sixteen characters are 384 long: a turned box of 347.55 by 217.98, repeating every 508 and 378.
    const long = watermarkLayout(
      { ...mark, text: '仅供内部使用，请勿外传，违者必究' },
      rect(0, 0, 2000, 1200),
      approximateMeasurer,
    );
    expect(xsOf(long.centers)).toEqual([193.78, 701.78, 1209.78, 1717.78]);
    expect(ysOf(long.centers)).toEqual([249.06, 627.06, 1005.06]);
    expect(long.centers).toHaveLength(12);
    expect(long.startX).toBe(-192);
    // The first copy is whole even in the corner: nothing of it lies left of or above the area.
    expect(long.centers[0].x - 347.55 / 2).toBeCloseTo(20, 1);
    expect(long.centers[0].y - 217.98 / 2).toBeCloseTo(140.07, 1);

    // A copy is laid out as soon as its box begins inside the area, however little shows.
    expect(watermarkLayout(mark, rect(0, 0, 30, 30), approximateMeasurer).centers).toHaveLength(1);
    expect(watermarkLayout(mark, rect(0, 0, 19, 30), approximateMeasurer).centers).toEqual([]);
    expect(watermarkLayout(mark, rect(0, 0, 30, 25), approximateMeasurer).centers).toEqual([]);
  });

  it('is stamped over everything else, turned and half transparent', () => {
    const { ctx, calls } = recordingContext();
    // Whatever its place among the elements, the watermark comes last: measured on the
    // reference, where its letters cover the lines drawn before it.
    drawElements(ctx, [mark, rectEl(10, 10, 50, 50)], rect(0, 0, 250, 100), approximateMeasurer);
    const layout = watermarkLayout(mark, rect(0, 0, 250, 100), approximateMeasurer);
    expect(layout.centers).toHaveLength(1);
    const [center] = layout.centers;
    expect(calls[0]).toEqual(['beginPath']);
    const names = calls.map((c) => c[0]);
    // The rectangle is drawn at full strength: the transparency begins after it and ends
    // with the watermark.
    expect(names.indexOf('stroke')).toBe(names.indexOf('save') - 1);
    expect(calls.slice(names.indexOf('save'))).toEqual([
      ['save'],
      ['globalAlpha=', 0.5],
      ['font=', layout.font],
      ['textBaseline=', 'alphabetic'],
      ['fillStyle=', '#4099F7'],
      ['save'],
      ['translate', center.x, center.y],
      ['rotate', -WATERMARK.angle],
      ['fillText', '水印字', -36, layout.baselineY],
      ['restore'],
      ['restore'],
    ]);
    expect(calls.filter((c) => c[0] === 'globalAlpha=')).toHaveLength(1);
  });
});
