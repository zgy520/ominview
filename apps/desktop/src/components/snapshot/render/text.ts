/**
 * Layout of annotation text, shared by the editing box, the text shown on the capture and the
 * exported picture, so that all three place every glyph alike. Lengths are image pixels.
 */

/** The font annotations are written in. */
export const TEXT_FONT_FAMILY = 'system-ui, "Segoe UI", "Microsoft YaHei UI", sans-serif';

/** A point is 4/3 of a pixel. */
const PX_PER_PT = 4 / 3;
/** Line height as a multiple of the font size: 28 px for 16 pt text. */
const LINE_HEIGHT_RATIO = 1.3125;

/** From the edge of a text box to the text. The editing box spends 1 px of it on its outline. */
export const TEXT_BOX_PADDING = 6;
export const TEXT_BOX_OUTLINE = 1;
/** Corner radius of a filled text box. */
export const TEXT_FILL_RADIUS = 4;

export interface FontMetrics {
  /** Height of the font above its baseline. */
  ascent: number;
  /** Depth of the font below its baseline. */
  descent: number;
}

export interface TextMeasurer {
  /** Metrics of a CSS font, such as `21.33px "Segoe UI", sans-serif`. */
  metrics(font: string): FontMetrics;
  /** Advance width of one line of text in that font. */
  width(font: string, text: string): number;
}

/** The size in a CSS font such as `bold 24px "Segoe UI"`. */
function fontSizeOf(font: string): number {
  const size = Number.parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? '');
  return Number.isFinite(size) && size > 0 ? size : 16;
}

/**
 * Stands in where no canvas exists: typical proportions of a UI font, with East Asian
 * characters a full em wide.
 */
export const approximateMeasurer: TextMeasurer = {
  metrics(font) {
    const size = fontSizeOf(font);
    return { ascent: size * 1.06, descent: size * 0.26 };
  },
  width(font, text) {
    const size = fontSizeOf(font);
    let ems = 0;
    for (const char of text) ems += (char.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.55;
    return ems * size;
  },
};

let canvasContext: CanvasRenderingContext2D | null | undefined;
const metricsCache = new Map<string, FontMetrics>();

function measuringContext(): CanvasRenderingContext2D | null {
  if (canvasContext === undefined) {
    canvasContext = null;
    if (typeof document !== 'undefined') {
      try {
        canvasContext = document.createElement('canvas').getContext('2d');
      } catch {
        canvasContext = null;
      }
    }
  }
  return canvasContext;
}

/** Measures with the browser's own text engine, the one that draws the text later. */
export const browserMeasurer: TextMeasurer = {
  metrics(font) {
    const cached = metricsCache.get(font);
    if (cached) return cached;
    const ctx = measuringContext();
    if (!ctx) return approximateMeasurer.metrics(font);
    ctx.font = font;
    const measured = ctx.measureText('x');
    const ascent = measured.fontBoundingBoxAscent;
    const descent = measured.fontBoundingBoxDescent;
    if (!(ascent > 0) || !(descent >= 0)) return approximateMeasurer.metrics(font);
    const metrics = { ascent, descent };
    metricsCache.set(font, metrics);
    return metrics;
  },
  width(font, text) {
    const ctx = measuringContext();
    if (!ctx) return approximateMeasurer.width(font, text);
    ctx.font = font;
    return ctx.measureText(text).width;
  },
};

export interface TextGeometry {
  fontPx: number;
  /** The CSS `font` value, also understood by a canvas. */
  font: string;
  lineHeight: number;
  /** From the top of the box to the baseline of the first line. */
  baseline: number;
}

/** Size of the letters, rounded so that the screen and the canvas are given the same number. */
export function textFontPx(fontPt: number): number {
  return Math.round(fontPt * PX_PER_PT * 100) / 100;
}

function lineHeightOf(fontPt: number): number {
  return Math.round(fontPt * PX_PER_PT * LINE_HEIGHT_RATIO);
}

/**
 * Where the baseline lies below the top of a line: the font sits in the middle of the line
 * height, on whole pixels, the way the browser lays out the editing box.
 */
export function baselineInLine(lineHeight: number, metrics: FontMetrics): number {
  const ascent = Math.round(metrics.ascent);
  const descent = Math.round(metrics.descent);
  return ascent + Math.floor((lineHeight - (ascent + descent)) / 2);
}

/** Font, line height and baseline of text of the given size in points. */
export function textGeometry(fontPt: number, measurer: TextMeasurer = browserMeasurer): TextGeometry {
  const fontPx = textFontPx(fontPt);
  const font = `${fontPx}px ${TEXT_FONT_FAMILY}`;
  const lineHeight = lineHeightOf(fontPt);
  return {
    fontPx,
    font,
    lineHeight,
    baseline: TEXT_BOX_PADDING + baselineInLine(lineHeight, measurer.metrics(font)),
  };
}

export function textLines(text: string): string[] {
  return text.split(/\r?\n/);
}

/** Size of the box around `text`, padding included: 12 wide and one line high when empty. */
export function measureTextBox(
  text: string,
  fontPt: number,
  measurer: TextMeasurer = browserMeasurer,
): { w: number; h: number } {
  const geometry = textGeometry(fontPt, measurer);
  const lines = textLines(text);
  let widest = 0;
  for (const line of lines) widest = Math.max(widest, measurer.width(geometry.font, line));
  return {
    w: Math.ceil(widest) + TEXT_BOX_PADDING * 2,
    h: lines.length * geometry.lineHeight + TEXT_BOX_PADDING * 2,
  };
}

/**
 * The top-left corner of the box of a text started by a click: the text begins at the click
 * and its first line is centered on it.
 */
export function textBoxOrigin(click: { x: number; y: number }, fontPt: number): { x: number; y: number } {
  return {
    x: click.x - TEXT_BOX_PADDING,
    y: click.y - TEXT_BOX_PADDING - Math.round(lineHeightOf(fontPt) / 2),
  };
}

/** Relative luminance of a `#RRGGBB` color, 0 for black to 1 for white. */
function luminance(color: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return 0;
  const value = Number.parseInt(color.slice(1), 16);
  const channel = (shift: number) => {
    const c = ((value >> shift) & 0xff) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

/** The color of the letters: the chosen color, or on a filled box whatever reads best on it. */
export function textInkColor(color: string, fill: boolean): string {
  if (!fill) return color;
  return luminance(color) > 0.5 ? '#000000' : '#FFFFFF';
}
