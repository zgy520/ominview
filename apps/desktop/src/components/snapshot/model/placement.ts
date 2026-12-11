import {
  BAR,
  MAGNIFIER,
  SECONDARY_BAR,
  SHORTCUT_PANEL,
  SIZE_LABEL,
  TOOLBAR,
} from '../tokens';
import { monitorAt, type StageMonitor } from './frame';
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

export function boxesOverlap(a: WidgetBox, b: WidgetBox): boolean {
  return (
    a.left < b.left + b.width &&
    b.left < a.left + a.width &&
    a.top < b.top + b.height &&
    b.top < a.top + a.height
  );
}

/**
 * The size label sits above the rectangle, left edges aligned. A rectangle that reaches the
 * top of its monitor carries the label inside its top-left corner instead, and so does one
 * whose label would lie under one of the bars in `avoid`.
 */
export function placeSizeLabel(
  rect: PxRect,
  monitor: StageMonitor,
  avoid: readonly WidgetBox[] = [],
): SizeLabelBox {
  const width = sizeLabelWidth(rectWidth(rect), rectHeight(rect)) * monitor.scale;
  const height = SIZE_LABEL.height * monitor.scale;
  const top = rect.top - onMonitor(SIZE_LABEL.gap, monitor) - height;
  const above: SizeLabelBox = { left: rect.left, top, width, height, inside: false };
  if (top >= monitor.rect.top && !avoid.some((box) => boxesOverlap(above, box))) {
    return above;
  }
  const inset = onMonitor(SIZE_LABEL.inset, monitor);
  return { left: rect.left + inset, top: rect.top + inset, width, height, inside: true };
}

/** Where a bar lies relative to the selection: below it, above it, or in its bottom right corner. */
export type BarSide = 'below' | 'above' | 'inside';

export interface ToolbarPlacement {
  box: WidgetBox;
  side: BarSide;
  /** The monitor the bars are laid out on: the one showing the selection's bottom right pixel. */
  monitor: StageMonitor;
}

function clampLeft(left: number, width: number, monitor: StageMonitor): number {
  return Math.max(monitor.rect.left, Math.min(left, monitor.rect.right - width));
}

/**
 * The toolbar hangs below the selection, right edges nearly aligned. Without room below it
 * moves above the selection, and without room there either into the selection's bottom right
 * corner. A selection narrower than the toolbar lets it stick out to the left.
 */
export function placeToolbar(
  selection: PxRect,
  monitors: readonly StageMonitor[],
  logicalWidth: number = TOOLBAR.width,
): ToolbarPlacement {
  const monitor = monitorAt(monitors, { x: selection.right - 1, y: selection.bottom - 1 });
  const width = logicalWidth * monitor.scale;
  const height = BAR.height * monitor.scale;
  const left = clampLeft(selection.right - TOOLBAR.rightInset - width, width, monitor);
  const box = (top: number): WidgetBox => ({ left, top, width, height });

  const below = selection.bottom + Math.floor(TOOLBAR.gapBelow * monitor.scale);
  if (below + height <= monitor.rect.bottom) return { box: box(below), side: 'below', monitor };

  const gapAbove = onMonitor(TOOLBAR.gapAbove, monitor);
  const above = selection.top - gapAbove - height;
  if (above >= monitor.rect.top) return { box: box(above), side: 'above', monitor };

  const inside = Math.min(selection.bottom, monitor.rect.bottom) - gapAbove - height;
  return { box: box(Math.max(monitor.rect.top, inside)), side: 'inside', monitor };
}

/**
 * The settings bar of a tool, `logicalWidth` wide, left-aligned with the toolbar. It lies on
 * the far side of the toolbar as seen from the selection, or on the near side when the far
 * side has no room.
 */
export function placeSecondaryBar(toolbar: ToolbarPlacement, logicalWidth: number): WidgetBox {
  const { monitor } = toolbar;
  const width = logicalWidth * monitor.scale;
  const height = BAR.height * monitor.scale;
  const gap = onMonitor(SECONDARY_BAR.gap, monitor);
  const below = toolbar.box.top + toolbar.box.height + gap;
  const above = toolbar.box.top - gap - height;
  const fitsBelow = below + height <= monitor.rect.bottom;
  const fitsAbove = above >= monitor.rect.top;
  const goesBelow = toolbar.side === 'below' ? fitsBelow || !fitsAbove : !fitsAbove && fitsBelow;
  return {
    left: clampLeft(toolbar.box.left, width, monitor),
    top: goesBelow ? below : above,
    width,
    height,
  };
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
