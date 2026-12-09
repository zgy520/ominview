import { MAGNIFIER, SHORTCUT_PANEL, SIZE_LABEL } from '../tokens';
import type { StageMonitor } from './frame';
import { rectHeight, rectWidth, type PxPoint, type PxRect } from './geometry';

/** A logical length on a monitor, in stage pixels. Distances round to whole pixels. */
export function onMonitor(logical: number, monitor: Pick<StageMonitor, 'scale'>): number {
  return Math.round(logical * monitor.scale);
}

export interface WidgetBox {
  /** Stage pixels. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The magnifier hangs below and to the right of the pointer. Where it would cross the right
 * or the bottom edge of the pointer's monitor it flips to the other side, per axis. On a
 * monitor too small for either side it stays on screen and may cover the pointer.
 */
export function placeMagnifier(cursor: PxPoint, monitor: StageMonitor): WidgetBox {
  const width = MAGNIFIER.width * monitor.scale;
  const height = MAGNIFIER.height * monitor.scale;
  const offset = onMonitor(MAGNIFIER.offset, monitor);
  const fitsRight = cursor.x + offset + width <= monitor.rect.right;
  const fitsBelow = cursor.y + offset + height <= monitor.rect.bottom;
  return {
    left: Math.max(monitor.rect.left, fitsRight ? cursor.x + offset : cursor.x - offset - width),
    top: Math.max(monitor.rect.top, fitsBelow ? cursor.y + offset : cursor.y - offset - height),
    width,
    height,
  };
}

function digitCount(value: number): number {
  return String(Math.max(0, Math.round(value))).length;
}

/** Logical width of the size label for a rectangle of `width` by `height` pixels. */
export function sizeLabelWidth(width: number, height: number): number {
  return SIZE_LABEL.baseWidth + SIZE_LABEL.digitWidth * (digitCount(width) + digitCount(height));
}

export interface SizeLabelBox extends WidgetBox {
  /** The label moved inside the rectangle because there is no room above it. */
  inside: boolean;
}

/**
 * The size label sits above the rectangle, left edges aligned. A rectangle that reaches the
 * top of its monitor carries the label inside its top-left corner instead.
 */
export function placeSizeLabel(rect: PxRect, monitor: StageMonitor): SizeLabelBox {
  const width = sizeLabelWidth(rectWidth(rect), rectHeight(rect)) * monitor.scale;
  const height = SIZE_LABEL.height * monitor.scale;
  const top = rect.top - onMonitor(SIZE_LABEL.gap, monitor) - height;
  if (top >= monitor.rect.top) {
    return { left: rect.left, top, width, height, inside: false };
  }
  const inset = onMonitor(SIZE_LABEL.inset, monitor);
  return { left: rect.left + inset, top: rect.top + inset, width, height, inside: true };
}

/** Logical height of the shortcut panel with `rows` lines: 200 with six, 232 with seven. */
export function shortcutPanelHeight(rows: number): number {
  return Math.ceil(
    SHORTCUT_PANEL.paddingTop +
      rows * SHORTCUT_PANEL.rowHeight +
      Math.max(0, rows - 1) * SHORTCUT_PANEL.rowGap +
      SHORTCUT_PANEL.paddingBottom,
  );
}

/** The shortcut panel rests in the bottom-left corner of the pointer's monitor. */
export function placeShortcutPanel(monitor: StageMonitor, rows: number): WidgetBox {
  const height = shortcutPanelHeight(rows) * monitor.scale;
  return {
    left: monitor.rect.left + onMonitor(SHORTCUT_PANEL.marginLeft, monitor),
    top: monitor.rect.bottom - onMonitor(SHORTCUT_PANEL.marginBottom, monitor) - height,
    width: SHORTCUT_PANEL.minWidth * monitor.scale,
    height,
  };
}
