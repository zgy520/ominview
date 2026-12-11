import type { TextElement } from '../model/elements';
import type { PxPoint } from '../model/geometry';
import type { TextSettings } from '../model/toolSettings';
import { browserMeasurer, measureTextBox, textBoxOrigin, type TextMeasurer } from '../render/text';
import type { DrawingTool } from './types';

/** Text: a click opens an editing box there instead of starting a drag. */
export const textTool: DrawingTool = {
  id: 'text',
  cursor: 'text',
  begin: () => null,
  drag: (draft) => draft,
  keep: () => false,
};

/** A text being written or rewritten; `id` is set while an existing text is edited. */
export interface TextDraft {
  id: string | null;
  /** Top-left corner of its box. */
  x: number;
  y: number;
  text: string;
  color: string;
  fontPt: number;
  fill: boolean;
}

/** The draft a click with the text tool starts: its text begins at the click. */
export function startTextDraft(click: PxPoint, settings: TextSettings): TextDraft {
  return { id: null, ...textBoxOrigin(click, settings.fontPt), text: '', ...settings };
}

export function draftFromElement(el: TextElement): TextDraft {
  return {
    id: el.id,
    x: el.x,
    y: el.y,
    text: el.text,
    color: el.color,
    fontPt: el.fontPt,
    fill: el.fill,
  };
}

/** The element a draft becomes, or `null` when nothing but white space was written. */
export function textElementFromDraft(
  draft: TextDraft,
  newId: () => string,
  measurer: TextMeasurer = browserMeasurer,
): TextElement | null {
  // A pasted tab would be drawn differently on screen and in the export; spaces are not.
  const text = draft.text.replace(/\t/g, '    ').replace(/\s+$/, '');
  if (text.trim().length === 0) return null;
  return {
    id: draft.id ?? newId(),
    kind: 'text',
    x: draft.x,
    y: draft.y,
    ...measureTextBox(text, draft.fontPt, measurer),
    text,
    color: draft.color,
    fontPt: draft.fontPt,
    fill: draft.fill,
  };
}

/** Gives a text another size, color or filling; its box follows the text. */
export function restyleText(
  el: TextElement,
  change: Partial<TextSettings>,
  measurer: TextMeasurer = browserMeasurer,
): TextElement {
  const next = { ...el, ...change };
  return { ...next, ...measureTextBox(next.text, next.fontPt, measurer) };
}
