/**
 * Sizes and colors of the capture UI, taken from `docs/snapshot-dingtalk-reference.md`.
 *
 * Unless noted, lengths are logical pixels of a 100 % monitor: a widget is drawn that size
 * times the scaling of the monitor it sits on. The selection border and its handles are the
 * exception: they are physical pixels on every monitor.
 */

export const ACCENT = '#007FFF';

/** Everything outside the detected window or the selection. */
export const DIM_COLOR = 'rgba(0, 0, 0, 0.5)';

/** Selection border, drawn outside the selected pixels. Physical pixels. */
export const BORDER_WIDTH = 2;

export const HANDLE = {
  /** Blue dot, physical pixels. */
  diameter: 8,
  /** White ring around the dot, physical pixels. */
  ring: 1,
  /** Pointer target around the dot, physical pixels. */
  hitSize: 16,
  /** A detected window shows handles only when its shorter side is at least this long. */
  minSide: 100,
} as const;

/** The pointer has to travel this far, in physical pixels, before a press becomes a drag. */
export const DRAG_THRESHOLD = 3;

export const SIZE_LABEL = {
  height: 26,
  /** Distance between the label and the top edge of the rectangle. */
  gap: 6,
  /** Offset from the rectangle's corner when the label has to move inside. */
  inset: 6,
  /** Width without digits; every digit adds `digitWidth`. */
  baseWidth: 50,
  digitWidth: 7,
  radius: 8,
  /** A thin dark rim and a wide soft shadow that is strongest below the label. */
  shadow:
    '0 0 0 1px rgba(0, 0, 0, 0.22), 0 6px 16px rgba(0, 0, 0, 0.15), 0 24px 48px rgba(0, 0, 0, 0.3)',
  fontSize: 12,
  color: '#171A1D',
  separatorColor: 'rgba(23, 26, 29, 0.6)',
  hoverOutline: 'rgba(0, 127, 255, 0.48)',
} as const;

export const MAGNIFIER = {
  width: 160,
  height: 230,
  /** Distance from the pointer to the nearest corner of the magnifier, on both axes. */
  offset: 20,
  /** Square zoom area on top; its outermost pixel ring is the border. */
  zoomSize: 160,
  /** The zoom area shows this many source pixels per side. */
  sourcePixels: 30,
  crosshair: 2,
  /** Border of the zoom area over a dark / a light pixel. */
  borderOnDark: '#FFFFFF',
  borderOnLight: '#707070',
  infoHeight: 70,
  infoBackground: 'rgba(32, 33, 36, 0.9)',
  /** Four lines of text, the first one this far below the top of the info area. */
  fontSize: 14,
  lineHeight: 16,
  paddingTop: 2,
  paddingLeft: 4,
  /** 8 px of color inside a 1 px white frame, this far below the top of the second line. */
  swatchSize: 10,
  swatchDrop: 2,
} as const;

export const SHORTCUT_PANEL = {
  /** Width with the Chinese descriptions; longer descriptions widen the panel. */
  minWidth: 314,
  marginLeft: 12,
  marginBottom: 13,
  background: 'rgba(54, 57, 59, 0.9)',
  outline: 'rgba(255, 255, 255, 0.16)',
  radius: 8,
  paddingTop: 9,
  paddingBottom: 10,
  paddingRight: 8,
  rowHeight: 24,
  rowGap: 7.4,
  /** The key caps end here and the description starts at `textLeft`, from the panel's left. */
  keysRight: 120,
  textLeft: 128,
  /** Room for the widest group of key caps: the four keys of the first row. */
  keysWidth: 112,
  /** Description text; it sits this far below the middle of its row. */
  fontSize: 18,
  textDrop: 2,
  keyFontSize: 14,
  keyOutline: 'rgba(255, 255, 255, 0.4)',
  keyRadius: 5,
  /** Space between key caps that are alternatives, such as W A S D. */
  keyGap: 16 / 3,
  /** A key cap of more than one character is its text plus this much on each side. */
  keyPadding: 5.5,
  /** The plus sign between the keys of a combination, and the space on each side of it. */
  plusColor: 'rgba(255, 255, 255, 0.35)',
  plusWidth: 9,
  plusGap: 2,
  /** The mouse pictogram that stands for dragging with the left button. */
  mouseWidth: 19,
} as const;

/** Arrow keys move the selection by one pixel, or by this many with Shift held. */
export const SELECTION_NUDGE_FAST = 10;

/** Design size of the aiming cursor; browsers refuse cursor images beyond 128 px. */
const CROSSHAIR_SIZE = 24;
const CROSSHAIR_MAX_SIZE = 128;
const crosshairCursors = new Map<number, string>();

/**
 * The pointer while aiming and dragging: cross hairs through a ring with a faint white filling,
 * hot spot in the middle. `scale` enlarges it like every widget on a scaled monitor.
 */
export function crosshairCursor(scale = 1): string {
  const size = Math.min(
    CROSSHAIR_MAX_SIZE,
    Math.max(CROSSHAIR_SIZE, Math.round(CROSSHAIR_SIZE * scale)),
  );
  let cursor = crosshairCursors.get(size);
  if (!cursor) {
    const hotSpot = Math.round(size / 2);
    const svg =
      `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}' viewBox='0 0 24 24'>` +
      "<circle cx='12' cy='12' r='7' fill='white' fill-opacity='0.4' stroke='%23171A1D' stroke-width='1.2'/>" +
      "<path d='M12 1v22M1 12h22' stroke='%23171A1D' stroke-opacity='0.85'/></svg>";
    cursor = `url("data:image/svg+xml,${svg}") ${hotSpot} ${hotSpot}, crosshair`;
    crosshairCursors.set(size, cursor);
  }
  return cursor;
}
