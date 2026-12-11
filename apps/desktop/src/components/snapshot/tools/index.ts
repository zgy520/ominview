import { isStroked, type SnapshotElement } from '../model/elements';
import type { ToolId } from '../model/toolbar';
import {
  clampMosaicBlock,
  clampOpacity,
  clampStrokeWidth,
  type SettingsChange,
  type TextSettings,
} from '../model/toolSettings';
import { MOSAIC } from '../tokens';
import { arrowTool } from './arrow';
import { ellipseTool } from './ellipse';
import { highlightTool } from './highlight';
import { mosaicTool } from './mosaic';
import { penTool } from './pen';
import { rectTool } from './rect';
import { restyleText, textTool } from './text';
import type { DrawingTool } from './types';
import { watermarkTool } from './watermark';

export type { DrawingTool, ToolCursor } from './types';

const DRAWING_TOOLS: Record<ToolId, DrawingTool> = {
  rect: rectTool,
  ellipse: ellipseTool,
  arrow: arrowTool,
  pen: penTool,
  mosaic: mosaicTool,
  text: textTool,
  highlight: highlightTool,
  watermark: watermarkTool,
};

export function drawingTool(id: ToolId | null): DrawingTool | null {
  return id ? DRAWING_TOOLS[id] : null;
}

/**
 * An element with a change from a settings bar applied: line width, color and arrow style for
 * lines; color, size and filling for text; the block size of pixelation; shape and darkness of
 * a highlight. Returns the element itself when nothing applies.
 */
export function restyleElement(el: SnapshotElement, change: SettingsChange): SnapshotElement {
  if (el.kind === 'text') {
    const delta: Partial<TextSettings> = {};
    if (change.color !== undefined && change.color !== el.color) delta.color = change.color;
    if (change.fontPt !== undefined && change.fontPt !== el.fontPt) delta.fontPt = change.fontPt;
    if (change.fill !== undefined && change.fill !== el.fill) delta.fill = change.fill;
    return Object.keys(delta).length > 0 ? restyleText(el, delta) : el;
  }
  if (el.kind === 'mosaic') {
    if (change.block === undefined) return el;
    const block = clampMosaicBlock(change.block);
    if (block === el.block) return el;
    // A smeared line stays as many blocks wide as it was drawn.
    return el.stroke
      ? { ...el, block, stroke: { ...el.stroke, width: Math.round(block * MOSAIC.brushBlocks) } }
      : { ...el, block };
  }
  if (el.kind === 'highlight') {
    let next = el;
    if (change.shape !== undefined && change.shape !== el.shape) {
      next = { ...next, shape: change.shape };
    }
    if (change.dim !== undefined && clampOpacity(change.dim) !== el.dim) {
      next = { ...next, dim: clampOpacity(change.dim) };
    }
    return next;
  }
  if (!isStroked(el)) return el;
  let next = el;
  if (change.width !== undefined && clampStrokeWidth(change.width) !== el.width) {
    next = { ...next, width: clampStrokeWidth(change.width) };
  }
  if (change.color !== undefined && change.color !== el.color) {
    next = { ...next, color: change.color };
  }
  if (next.kind === 'arrow' && change.style !== undefined && change.style !== next.style) {
    next = { ...next, style: change.style };
  }
  return next;
}
