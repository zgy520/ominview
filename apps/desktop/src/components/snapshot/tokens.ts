/**
 * Sizes and colors of the capture UI; see `docs/snapshot-studio.md`.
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

/** The annotation colors, in the order of the swatches. */
export const PALETTE = [
  '#EB4025',
  '#FFCC00',
  '#4099F7',
  '#34C759',
  '#FFFFFF',
  '#999999',
  '#000000',
] as const;

/** Line width of the stroke tools, in image pixels. */
export const STROKE_WIDTH = { min: 1, max: 24, initial: 4 } as const;

/** Text sizes in points; a point is 4/3 of an image pixel. */
export const TEXT_SIZES_PT = [8, 12, 16, 24, 36, 48, 60, 72] as const;
export const TEXT_SIZE_INITIAL_PT = 16;

/** Pixelation: the side of a block in image pixels; a smeared line is `brushBlocks` blocks wide. */
export const MOSAIC = { min: 6, max: 36, initial: 16, brushBlocks: 2.5 } as const;

/**
 * How dark the surroundings of a highlighted area get, and how opaque a watermark is: the whole
 * range, in steps of one percent. A notch of the wheel is one step.
 */
export const OPACITY = { min: 0, max: 1, initial: 0.5, step: 0.01 } as const;

/** The watermark: the same words tiled over the whole selection. Image pixels. */
export const WATERMARK = {
  maxChars: 16,
  fontPx: 24,
  /** The lines rise to the right by 30 degrees. */
  angle: Math.PI / 6,
  /** Height of the box around one copy before it is turned; its width is that of the words. */
  lineHeight: 30,
  /**
   * Free space between the upright boxes around two neighboring turned copies. Three Chinese
   * characters repeat every 237 pixels across and every 222 down, six every 300 and 258, as
   * measured.
   */
  gap: 160,
  /**
   * Every copy sits at the bottom of a square as wide as its upright box. The first square
   * starts this far from the top-left corner of the selection.
   */
  marginX: 20,
  marginY: 10.5,
} as const;

/** Corner radius of a drawn rectangle, measured on the middle of its line. Image pixels. */
export const RECT_CORNER_RADIUS = 5;

/** Handles of a selected annotation: white dots outlined in its color. Physical pixels. */
export const ELEMENT_HANDLE = {
  diameter: 12,
  /** A press this close to a handle's middle grabs it. */
  grabRadius: 8,
  /** A press this close to an annotation's line counts as on it. */
  lineTolerance: 4,
} as const;

/** The white floating bars: the toolbar and the bar with a tool's settings below it. */
export const BAR = {
  height: 40,
  radius: 8,
  /** The visible shape is this much smaller than the bar's box on every side. */
  inset: 1,
  background: '#FFFFFF',
  shadow: '0 6px 16px rgba(0, 0, 0, 0.15), 0 24px 48px rgba(0, 0, 0, 0.3)',
  ink: '#171A1D',
  /** Disabled icons, separators, outlines and the background of a hovered or active button. */
  muted: '#E0E2E4',
} as const;

export const TOOLBAR = {
  width: 620,
  /** Space between the selection and a toolbar below it / above it. */
  gapBelow: 5,
  gapAbove: 6,
  /** The toolbar ends this many physical pixels before the selection's right edge. */
  rightInset: 1,
  /** Middle of the drag handle and of the first button, from the toolbar's left edge. */
  gripCenter: 15.5,
  firstCenter: 45.5,
  /** Distance between the middles of two neighboring buttons. */
  pitch: 40,
  /** Extra distance where a separator stands between two buttons. */
  separatorSpace: 14,
  separatorHeight: 20,
  /** Background of a hovered or active button. */
  buttonSize: 28,
  buttonRadius: 4,
  exitColor: '#FF5219',
  copyColor: '#00B042',
} as const;

export const SECONDARY_BAR = {
  /** Space between the toolbar and the settings bar. */
  gap: 6,
  /** Space between the last control and the bar's right edge. */
  paddingRight: 24,
  separatorHeight: 16,
  swatchSize: 20,
  swatchPitch: 36,
  swatchRadius: 4,
  dropdownWidth: 66,
  dropdownHeight: 24,
  /** Height of one entry in the list of arrow styles / of text sizes. */
  arrowItemHeight: 30,
  textItemHeight: 29,
} as const;

export const TOOLTIP = {
  /** Hovering this long shows the tooltip; moving on to another button shows its tooltip at once. */
  delayMs: 700,
  height: 30,
  paddingX: 12,
  fontSize: 12,
  background: '#3C4046',
  /** Its top-left corner, from the pointer. */
  offsetX: 2,
  offsetY: 11,
} as const;

/** The menu a right-click inside the selection opens, the corner of its box at the pointer. */
export const CONTEXT_MENU = {
  /** Width of the box with short labels; longer ones widen it. */
  width: 148,
  /** The white surface is this much smaller than the box on every side: room for its shadow. */
  inset: 6,
  rowHeight: 32,
  paddingY: 4,
  /** From the edge of the surface to the labels. */
  paddingX: 12,
  radius: 8,
  fontSize: 16,
  shadow: '0 0 3px rgba(0, 0, 0, 0.45)',
} as const;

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
