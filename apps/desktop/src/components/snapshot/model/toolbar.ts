import { SECONDARY_BAR, TOOLBAR } from '../tokens';
import type { SettingsToolId } from './toolSettings';

/** The drawing tools, in toolbar order; Ctrl+1 to Ctrl+8 select them. */
export type ToolId =
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'pen'
  | 'mosaic'
  | 'text'
  | 'highlight'
  | 'watermark';

export type ToolbarActionId = 'pin' | 'scroll' | 'undo' | 'save' | 'exit' | 'copy';

export type ToolbarButtonId = ToolId | ToolbarActionId;

export const TOOL_IDS: readonly ToolId[] = [
  'rect',
  'ellipse',
  'arrow',
  'pen',
  'mosaic',
  'text',
  'highlight',
  'watermark',
];

/** Buttons from left to right; a separator stands between two groups. */
const TOOLBAR_GROUPS: readonly (readonly ToolbarButtonId[])[] = [
  TOOL_IDS,
  ['pin', 'scroll'],
  ['undo', 'save', 'exit', 'copy'],
];

const ACTION_SHORTCUTS: Record<ToolbarActionId, readonly string[] | null> = {
  pin: ['Ctrl', 'T'],
  scroll: null,
  undo: ['Ctrl', 'Z'],
  save: ['Ctrl', 'S'],
  exit: ['Esc'],
  copy: ['Ctrl', 'C'],
};

export interface ToolbarButton {
  id: ToolbarButtonId;
  /** Middle of the button, in logical pixels from the toolbar's left edge. */
  center: number;
  /** Keys of its shortcut, pressed together; `null` when it has none. */
  shortcut: readonly string[] | null;
}

export interface ToolbarLayout {
  buttons: ToolbarButton[];
  /** Middles of the separators. */
  separators: number[];
}

export function isToolId(id: ToolbarButtonId): id is ToolId {
  return (TOOL_IDS as readonly string[]).includes(id);
}

/** The digit that selects a tool together with Ctrl. */
export function toolDigit(tool: ToolId): number {
  return TOOL_IDS.indexOf(tool) + 1;
}

export function toolForDigit(digit: number): ToolId | null {
  return TOOL_IDS[digit - 1] ?? null;
}

function buildToolbarLayout(): ToolbarLayout {
  const buttons: ToolbarButton[] = [];
  const separators: number[] = [];
  let center = TOOLBAR.firstCenter;
  TOOLBAR_GROUPS.forEach((group, groupIdx) => {
    if (groupIdx > 0) {
      // `center` is where the next button would stand without a separator.
      separators.push(center - TOOLBAR.pitch / 2 + TOOLBAR.separatorSpace / 2);
      center += TOOLBAR.separatorSpace;
    }
    for (const id of group) {
      const shortcut = isToolId(id) ? ['Ctrl', String(toolDigit(id))] : ACTION_SHORTCUTS[id];
      buttons.push({ id, center, shortcut });
      center += TOOLBAR.pitch;
    }
  });
  return { buttons, separators };
}

export const TOOLBAR_LAYOUT: ToolbarLayout = buildToolbarLayout();

/** One control of a settings bar and where it starts, in logical pixels from the bar's left edge. */
export interface SecondaryControl {
  kind:
    | 'thickness'
    | 'separator'
    | 'swatches'
    | 'arrowStyle'
    | 'fontSize'
    | 'fill'
    | 'block'
    | 'mosaicMode'
    | 'highlightShape'
    | 'opacityLabel'
    | 'opacity'
    | 'watermarkText';
  x: number;
}

export interface SecondaryBarLayout {
  controls: SecondaryControl[];
  /** Logical width of the bar. */
  width: number;
}

/** Width of the text field of the watermark, and of the short sliders without dots. */
export const WATERMARK_FIELD_WIDTH = 204;
export const OPACITY_TRACK_WIDTH = 58;
/** Two mode buttons side by side: the middle of the first, and the distance to the second. */
export const MODE_BUTTON_PITCH = 44;
/** Width of the word in front of an opacity slider in Chinese; the layouts were measured with it. */
export const OPACITY_LABEL_WIDTH = 42;
/** Space between that word and its slider. */
const OPACITY_LABEL_GAP = 12;

function withSwatches(controls: SecondaryControl[], swatchesAt: number): SecondaryBarLayout {
  const swatchesWidth = SECONDARY_BAR.swatchPitch * 6 + SECONDARY_BAR.swatchSize;
  return {
    controls: [...controls, { kind: 'swatches', x: swatchesAt }],
    width: swatchesAt + swatchesWidth + SECONDARY_BAR.paddingRight,
  };
}

/**
 * The controls of a tool's settings bar: 406 wide for the plain stroke tools. `labelWidth` is
 * the width of the word in front of an opacity slider in the current language; what follows
 * it moves along, so that a longer word makes the bar wider instead of running into the slider.
 */
export function secondaryBarLayout(
  tool: SettingsToolId,
  labelWidth: number = OPACITY_LABEL_WIDTH,
): SecondaryBarLayout {
  const afterLabel = Math.ceil(labelWidth) + OPACITY_LABEL_GAP;
  switch (tool) {
    case 'arrow':
      return withSwatches(
        [
          { kind: 'thickness', x: 12 },
          { kind: 'separator', x: 128 },
          { kind: 'arrowStyle', x: 146 },
          { kind: 'separator', x: 224 },
        ],
        242,
      );
    case 'text':
      return withSwatches(
        [
          { kind: 'fill', x: 12 },
          { kind: 'fontSize', x: 56 },
          { kind: 'separator', x: 134 },
        ],
        152,
      );
    case 'mosaic':
      // Block size, then the two ways to apply it: smearing and boxing.
      return {
        controls: [
          { kind: 'block', x: 12 },
          { kind: 'separator', x: 128 },
          { kind: 'mosaicMode', x: 146 },
        ],
        width: 146 + MODE_BUTTON_PITCH + TOOLBAR.buttonSize + SECONDARY_BAR.paddingRight,
      };
    case 'highlight': {
      const slider = 114 + afterLabel;
      return {
        controls: [
          { kind: 'highlightShape', x: 11.5 },
          { kind: 'separator', x: 96 },
          { kind: 'opacityLabel', x: 114 },
          { kind: 'opacity', x: slider },
        ],
        width: slider + OPACITY_TRACK_WIDTH + 28,
      };
    }
    case 'watermark': {
      const slider = 246 + afterLabel;
      return withSwatches(
        [
          { kind: 'watermarkText', x: 12 },
          { kind: 'separator', x: 228 },
          { kind: 'opacityLabel', x: 246 },
          { kind: 'opacity', x: slider },
          { kind: 'separator', x: slider + 74 },
        ],
        slider + 92,
      );
    }
    default:
      return withSwatches(
        [
          { kind: 'thickness', x: 12 },
          { kind: 'separator', x: 128 },
        ],
        146,
      );
  }
}
