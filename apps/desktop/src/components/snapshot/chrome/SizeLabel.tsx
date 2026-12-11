import {
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { StageMonitor } from '../model/frame';
import { rectHeight, rectWidth, type PxRect } from '../model/geometry';
import { placeSizeLabel, type WidgetBox } from '../model/placement';
import { ACCENT, SIZE_LABEL } from '../tokens';
import { StageWidget } from './StageWidget';

interface SizeLabelProps {
  /** The detected window or the selection, in stage pixels. */
  rect: PxRect;
  /** The monitor the rectangle starts on. */
  monitor: StageMonitor;
  /** Bars the label must not lie under; it moves into the rectangle instead. */
  avoid?: readonly WidgetBox[];
  /** Given once a selection exists: a typed size is applied with Enter. */
  onResize?: (width: number, height: number) => void;
}

type Field = 'width' | 'height';

const MAX_DIGITS = 5;
/** Outline of a number box: invisible, light blue under the pointer, solid while editing. */
const NUMBER_OUTLINE = 2;
/** Between the outline and the first digit; the rest of the box's extra width follows the last. */
const NUMBER_PADDING_START = 3;
/** What a number box is wider than its digits. */
const NUMBER_EXTRA = 12;
const NUMBER_HEIGHT = 18;
/** Room between the two number boxes, with the multiplication sign in its middle. */
const SEPARATOR_WIDTH = 18;
const SIDE_PADDING = (SIZE_LABEL.baseWidth - 2 - NUMBER_EXTRA * 2 - SEPARATOR_WIDTH) / 2;

function numberBoxWidth(text: string): number {
  return Math.max(1, text.length) * SIZE_LABEL.digitWidth + NUMBER_EXTRA;
}

/**
 * `width × height` of the rectangle, shown above its top-left corner. With `onResize` the two
 * numbers are editable: Enter applies them, Esc or leaving the label drops the edit.
 */
export function SizeLabel({ rect, monitor, avoid, onResize }: SizeLabelProps) {
  const { t } = useTranslation();
  const width = rectWidth(rect);
  const height = rectHeight(rect);
  const [draft, setDraft] = useState<Record<Field, string> | null>(null);
  const box = placeSizeLabel(rect, monitor, avoid);
  const shown: Record<Field, string> = draft ?? { width: String(width), height: String(height) };

  const commit = () => {
    if (!draft || !onResize) return;
    const nextWidth = Number.parseInt(draft.width, 10);
    const nextHeight = Number.parseInt(draft.height, 10);
    onResize(nextWidth > 0 ? nextWidth : width, nextHeight > 0 ? nextHeight : height);
    setDraft(null);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setDraft(null);
      e.currentTarget.blur();
    }
  };

  const numberStyle = (text: string) => ({
    width: numberBoxWidth(text),
    height: NUMBER_HEIGHT,
    paddingBlock: 0,
    paddingInlineStart: NUMBER_PADDING_START,
    paddingInlineEnd: 0,
    borderWidth: NUMBER_OUTLINE,
    borderRadius: 4,
    textAlign: 'start' as const,
    fontSize: SIZE_LABEL.fontSize,
    lineHeight: `${NUMBER_HEIGHT - NUMBER_OUTLINE * 2}px`,
    color: SIZE_LABEL.color,
  });

  const renderNumber = (field: Field) => {
    const text = shown[field];
    const label = t(field === 'width' ? 'snapshot.size_width' : 'snapshot.size_height');
    if (!onResize) {
      return (
        <span
          data-testid={`snapshot-size-${field}`}
          aria-label={label}
          className="box-border block shrink-0 border-solid border-transparent"
          style={numberStyle(text)}
        >
          {text}
        </span>
      );
    }
    return (
      <input
        data-testid={`snapshot-size-${field}`}
        aria-label={label}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        value={text}
        onFocus={() => {
          setDraft((prev) => prev ?? { width: String(width), height: String(height) });
        }}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, '').slice(0, MAX_DIGITS);
          setDraft((prev) => ({
            ...(prev ?? { width: String(width), height: String(height) }),
            [field]: digits,
          }));
        }}
        onBlur={(e) => {
          // Moving between the two numbers keeps the edit; leaving the label drops it.
          const next = e.relatedTarget as HTMLElement | null;
          if (!next || !e.currentTarget.parentElement?.contains(next)) setDraft(null);
        }}
        onKeyDown={handleKeyDown}
        className="box-border block shrink-0 border-solid border-transparent bg-transparent outline-none hover:border-[var(--ov-size-hover)] focus:border-[var(--ov-size-focus)]"
        style={numberStyle(text)}
      />
    );
  };

  return (
    <StageWidget
      left={box.left}
      top={box.top}
      scale={monitor.scale}
      testId="snapshot-size-label"
      className="z-30"
      style={{ pointerEvents: onResize ? 'auto' : 'none' }}
    >
      <div
        data-inside={box.inside ? 'true' : 'false'}
        onPointerDown={(e) => e.stopPropagation()}
        className="box-border"
        style={{ height: SIZE_LABEL.height, padding: 1 }}
      >
        <div
          className="box-border flex items-center bg-white"
          style={
            {
              height: SIZE_LABEL.height - 2,
              paddingInline: SIDE_PADDING,
              borderRadius: SIZE_LABEL.radius,
              boxShadow: SIZE_LABEL.shadow,
              fontVariantNumeric: 'tabular-nums',
              '--ov-size-hover': SIZE_LABEL.hoverOutline,
              '--ov-size-focus': ACCENT,
            } as CSSProperties
          }
        >
          {renderNumber('width')}
          <span
            aria-hidden="true"
            className="shrink-0 text-center"
            style={{
              width: SEPARATOR_WIDTH,
              fontSize: SIZE_LABEL.fontSize,
              lineHeight: `${NUMBER_HEIGHT}px`,
              color: SIZE_LABEL.separatorColor,
            }}
          >
            ×
          </span>
          {renderNumber('height')}
        </div>
      </div>
    </StageWidget>
  );
}
