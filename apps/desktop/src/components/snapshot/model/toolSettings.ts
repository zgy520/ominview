import {
  MOSAIC,
  OPACITY,
  PALETTE,
  STROKE_WIDTH,
  TEXT_SIZE_INITIAL_PT,
  TEXT_SIZES_PT,
  WATERMARK,
} from '../tokens';
import { ARROW_STYLES, type ArrowStyle } from './elements';

/**
 * What each tool draws with. Every tool keeps its own values, and they outlive the capture:
 * they are stored as one JSON value under `TOOL_SETTINGS_PREF_KEY`.
 */

export interface StrokeSettings {
  color: string;
  /** Line width in image pixels. */
  width: number;
}

export interface ArrowSettings extends StrokeSettings {
  style: ArrowStyle;
}

export interface TextSettings {
  color: string;
  fontPt: number;
  /** Text on a block of its color instead of colored text. */
  fill: boolean;
}

export type MosaicMode = 'box' | 'smear';

export interface MosaicSettings {
  /** Pixelate a dragged box, or a line smeared with the pointer. */
  mode: MosaicMode;
  /** Side of one block in image pixels. */
  block: number;
}

export type HighlightShape = 'rect' | 'ellipse';

export interface HighlightSettings {
  shape: HighlightShape;
  /** How dark everything around the highlighted area gets, from 0 to 1. */
  dim: number;
}

export interface WatermarkSettings {
  text: string;
  color: string;
  opacity: number;
}

export interface ToolSettings {
  rect: StrokeSettings;
  ellipse: StrokeSettings;
  arrow: ArrowSettings;
  pen: StrokeSettings;
  mosaic: MosaicSettings;
  text: TextSettings;
  highlight: HighlightSettings;
  watermark: WatermarkSettings;
}

/** Every tool has settings; the name tells where a tool id is used as a key of them. */
export type SettingsToolId = keyof ToolSettings;

/** A change made in a settings bar; a tool takes from it what it has a setting for. */
export interface SettingsChange {
  width?: number;
  color?: string;
  style?: ArrowStyle;
  fontPt?: number;
  fill?: boolean;
  mode?: MosaicMode;
  block?: number;
  shape?: HighlightShape;
  dim?: number;
  text?: string;
  opacity?: number;
}

export const TOOL_SETTINGS_PREF_KEY = 'snapshot_tool_settings';

export function defaultToolSettings(): ToolSettings {
  const stroke = (): StrokeSettings => ({ color: PALETTE[0], width: STROKE_WIDTH.initial });
  return {
    rect: stroke(),
    ellipse: stroke(),
    arrow: { ...stroke(), style: 'arrow' },
    pen: stroke(),
    mosaic: { mode: 'box', block: MOSAIC.initial },
    text: { color: PALETTE[0], fontPt: TEXT_SIZE_INITIAL_PT, fill: false },
    highlight: { shape: 'rect', dim: OPACITY.initial },
    watermark: { text: '', color: PALETTE[0], opacity: OPACITY.initial },
  };
}

export function clampStrokeWidth(width: number): number {
  if (!Number.isFinite(width)) return STROKE_WIDTH.initial;
  return Math.max(STROKE_WIDTH.min, Math.min(STROKE_WIDTH.max, Math.round(width)));
}

export function clampMosaicBlock(block: number): number {
  if (!Number.isFinite(block)) return MOSAIC.initial;
  return Math.max(MOSAIC.min, Math.min(MOSAIC.max, Math.round(block)));
}

/** An opacity on the slider's grid: from nothing to all, in steps of one percent. */
export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return OPACITY.initial;
  const stepped = Math.round(value / OPACITY.step) * OPACITY.step;
  return Math.round(Math.max(OPACITY.min, Math.min(OPACITY.max, stepped)) * 100) / 100;
}

/** What a watermark may say: one line of at most sixteen characters. */
export function clampWatermarkText(text: string): string {
  return Array.from(text.replace(/[\r\n\t]+/g, ' ')).slice(0, WATERMARK.maxChars).join('');
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function paletteColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const upper = value.toUpperCase();
  return (PALETTE as readonly string[]).includes(upper) ? upper : fallback;
}

function oneOf<T extends string | number>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return (allowed as readonly unknown[]).includes(value) ? (value as T) : fallback;
}

function numberOr(value: unknown, clamp: (n: number) => number, fallback: number): number {
  return typeof value === 'number' ? clamp(value) : fallback;
}

const MOSAIC_MODES: readonly MosaicMode[] = ['box', 'smear'];
const HIGHLIGHT_SHAPES: readonly HighlightShape[] = ['rect', 'ellipse'];

/**
 * Brings a tool's settings into shape: every value that is missing, of the wrong type or out
 * of range is replaced by the one in `fallback`.
 */
function shapeSettings<K extends SettingsToolId>(
  tool: K,
  value: unknown,
  fallback: ToolSettings[K],
): ToolSettings[K];
function shapeSettings(
  tool: SettingsToolId,
  value: unknown,
  fallback: ToolSettings[SettingsToolId],
): ToolSettings[SettingsToolId] {
  const raw = asRecord(value);
  switch (tool) {
    case 'rect':
    case 'ellipse':
    case 'pen': {
      const old = fallback as StrokeSettings;
      return {
        color: paletteColor(raw.color, old.color),
        width: numberOr(raw.width, clampStrokeWidth, old.width),
      };
    }
    case 'arrow': {
      const old = fallback as ArrowSettings;
      return {
        color: paletteColor(raw.color, old.color),
        width: numberOr(raw.width, clampStrokeWidth, old.width),
        style: oneOf(raw.style, ARROW_STYLES, old.style),
      };
    }
    case 'mosaic': {
      const old = fallback as MosaicSettings;
      return {
        mode: oneOf(raw.mode, MOSAIC_MODES, old.mode),
        block: numberOr(raw.block, clampMosaicBlock, old.block),
      };
    }
    case 'text': {
      const old = fallback as TextSettings;
      return {
        color: paletteColor(raw.color, old.color),
        fontPt: oneOf<number>(raw.fontPt, TEXT_SIZES_PT, old.fontPt),
        fill: typeof raw.fill === 'boolean' ? raw.fill : old.fill,
      };
    }
    case 'highlight': {
      const old = fallback as HighlightSettings;
      return {
        shape: oneOf(raw.shape, HIGHLIGHT_SHAPES, old.shape),
        dim: numberOr(raw.dim, clampOpacity, old.dim),
      };
    }
    case 'watermark': {
      const old = fallback as WatermarkSettings;
      return {
        text: typeof raw.text === 'string' ? clampWatermarkText(raw.text) : old.text,
        color: paletteColor(raw.color, old.color),
        opacity: numberOr(raw.opacity, clampOpacity, old.opacity),
      };
    }
  }
}

const TOOLS: readonly SettingsToolId[] = [
  'rect',
  'ellipse',
  'arrow',
  'pen',
  'mosaic',
  'text',
  'highlight',
  'watermark',
];

/**
 * Reads stored settings. Anything missing, of the wrong type or out of range falls back to
 * its default, so a value written by another version never breaks a tool.
 */
export function sanitizeToolSettings(value: unknown): ToolSettings {
  const defaults = defaultToolSettings();
  const raw = asRecord(value);
  const out = {} as Record<SettingsToolId, unknown>;
  for (const tool of TOOLS) out[tool] = shapeSettings(tool, raw[tool], defaults[tool]);
  return out as ToolSettings;
}

/** The settings with `change` applied to one tool; what that tool has no setting for is ignored. */
export function changeToolSettings(
  settings: ToolSettings,
  tool: SettingsToolId,
  change: SettingsChange,
): ToolSettings {
  // Only the fields of the change that were given take part; the rest keeps its value.
  const given = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
  return { ...settings, [tool]: shapeSettings(tool, given, settings[tool]) };
}
