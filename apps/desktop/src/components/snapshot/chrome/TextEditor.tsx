import { useEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import {
  TEXT_BOX_OUTLINE,
  TEXT_BOX_PADDING,
  TEXT_FILL_RADIUS,
  TEXT_FONT_FAMILY,
  textGeometry,
  textInkColor,
} from '../render/text';
import type { TextDraft } from '../tools/text';

interface TextEditorProps {
  draft: TextDraft;
  /** Accessible name of the input. */
  label: string;
  onChange: (text: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  /** A press on the rim around the box: the box is dragged to another place. */
  onMovePointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
}

/** Width of the rim around the box by which it can be dragged. */
const DRAG_RIM = 6;

/**
 * The box a text is written in, placed where the text will stand. It is outlined in the text's
 * color, grows with what is typed and shows the letters exactly where they stay afterwards.
 * Enter starts a new line; Ctrl+Enter or a click elsewhere finishes, Esc gives the edit up.
 */
export function TextEditor({
  draft,
  label,
  onChange,
  onCommit,
  onCancel,
  onMovePointerDown,
}: TextEditorProps) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const geometry = textGeometry(draft.fontPt);
  const ink = textInkColor(draft.color, draft.fill);

  // A new box takes the keyboard; reopening a text puts the caret behind it.
  const identity = draft.id ?? 'new';
  useEffect(() => {
    const focus = () => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      const end = input.value.length;
      try {
        input.setSelectionRange(end, end);
      } catch {
        // Not every environment can place the caret.
      }
    };
    focus();
    if (typeof window.requestAnimationFrame !== 'function') return;
    const frame = window.requestAnimationFrame(focus);
    return () => window.cancelAnimationFrame(frame);
  }, [identity]);

  const textStyle: CSSProperties = {
    margin: 0,
    padding: TEXT_BOX_PADDING - TEXT_BOX_OUTLINE,
    fontFamily: TEXT_FONT_FAMILY,
    fontSize: geometry.fontPx,
    fontWeight: 400,
    fontFeatureSettings: 'normal',
    letterSpacing: 'normal',
    lineHeight: `${geometry.lineHeight}px`,
    whiteSpace: 'pre',
  };
  // An empty last line still needs something to give it its height.
  const mirrored = draft.text === '' || draft.text.endsWith('\n') ? `${draft.text}\u200b` : draft.text;

  return (
    <div
      data-testid="snapshot-text-editor"
      className="absolute z-20"
      style={{ left: draft.x, top: draft.y }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div
        data-testid="snapshot-text-drag-rim"
        className="absolute cursor-move"
        style={{ inset: -DRAG_RIM }}
        onPointerDown={(e) => {
          if (e.button !== 0 || !Number.isFinite(e.clientX)) return;
          // The text keeps the keyboard while its box is dragged.
          e.preventDefault();
          e.stopPropagation();
          onMovePointerDown(e);
        }}
      />
      <div
        data-testid="snapshot-text-box"
        data-fill={draft.fill ? 'true' : 'false'}
        className="relative box-border"
        style={{
          border: `${TEXT_BOX_OUTLINE}px solid ${draft.color}`,
          borderRadius: draft.fill ? TEXT_FILL_RADIUS : 0,
          backgroundColor: draft.fill ? draft.color : 'transparent',
        }}
      >
        {/* Sizes the box: the same text, laid out invisibly. */}
        <span aria-hidden="true" className="invisible block" style={textStyle}>
          {mirrored}
        </span>
        <textarea
          ref={inputRef}
          data-testid="snapshot-text-input"
          aria-label={label}
          value={draft.text}
          rows={1}
          spellCheck={false}
          autoComplete="off"
          className="absolute left-0 top-0 block h-full w-full cursor-text resize-none overflow-hidden border-0 bg-transparent outline-none"
          style={{ ...textStyle, color: ink, caretColor: ink }}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // Keys pressed while an input method composes belong to it.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              e.stopPropagation();
              onCommit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            }
          }}
        />
      </div>
    </div>
  );
}
