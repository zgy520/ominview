import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { WidgetBox } from '../model/placement';
import {
  isToolId,
  TOOLBAR_LAYOUT,
  type ToolbarActionId,
  type ToolbarButton,
  type ToolbarButtonId,
  type ToolId,
} from '../model/toolbar';
import { ACCENT, BAR, TOOLBAR, TOOLTIP } from '../tokens';
import { BarSeparator, BarSurface } from './BarSurface';
import { StageWidget } from './StageWidget';
import { ToolbarIcon } from './ToolbarIcons';

const LABEL_KEYS: Record<ToolbarButtonId, string> = {
  rect: 'snapshot.tool_rect',
  ellipse: 'snapshot.tool_ellipse',
  arrow: 'snapshot.tool_arrow',
  pen: 'snapshot.tool_pen',
  mosaic: 'snapshot.tool_mosaic',
  text: 'snapshot.tool_text',
  highlight: 'snapshot.tool_highlight',
  watermark: 'snapshot.tool_watermark',
  pin: 'snapshot.action_pin',
  scroll: 'snapshot.action_scroll',
  undo: 'snapshot.action_undo',
  save: 'snapshot.action_save',
  exit: 'snapshot.action_exit',
  copy: 'snapshot.action_copy',
};

/** Moving on to another button within this time shows its tooltip without the delay. */
const TOOLTIP_LINGER_MS = 500;

interface ToolbarProps {
  /** The toolbar's box in stage pixels. */
  box: WidgetBox;
  /** Scaling of the monitor it is on. */
  scale: number;
  activeTool: ToolId | null;
  canUndo: boolean;
  /** A copy or save is under way. */
  busy: boolean;
  onSelectTool: (tool: ToolId) => void;
  onAction: (action: ToolbarActionId) => void;
  /** A press on the drag handle. */
  onGripPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
}

interface TooltipState {
  id: ToolbarButtonId;
  /** Top-left corner in logical pixels from the toolbar's corner. */
  left: number;
  top: number;
}

/**
 * The bar of tools and actions that goes with a selection. Buttons carry no text: hovering
 * one for a moment names it and its shortcut.
 */
export function Toolbar({
  box,
  scale,
  activeTool,
  canUndo,
  busy,
  onSelectTool,
  onAction,
  onGripPointerDown,
}: ToolbarProps) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef({ x: 0, y: 0 });
  const timerRef = useRef<number | null>(null);
  const hiddenAtRef = useRef(Number.NEGATIVE_INFINITY);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  useEffect(() => clearTimer, [clearTimer]);

  const labelOf = (id: ToolbarButtonId) => t(LABEL_KEYS[id]);

  const isDisabled = (id: ToolbarButtonId): boolean => {
    if (isToolId(id)) return false;
    if (id === 'undo') return !canUndo;
    return busy && (id === 'save' || id === 'copy' || id === 'pin' || id === 'scroll');
  };

  /** The pointer in logical pixels from the toolbar's corner. */
  const trackPointer = (e: ReactPointerEvent) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const zoom = rect.width > 0 ? rect.width / TOOLBAR.width : 1;
    pointerRef.current = {
      x: (e.clientX - rect.left) / zoom,
      y: (e.clientY - rect.top) / zoom,
    };
  };

  const showTooltip = (id: ToolbarButtonId) => {
    clearTimer();
    setTooltip({
      id,
      left: pointerRef.current.x + TOOLTIP.offsetX,
      top: pointerRef.current.y + TOOLTIP.offsetY,
    });
  };

  const hideTooltip = () => {
    clearTimer();
    setTooltip((current) => {
      if (current) hiddenAtRef.current = Date.now();
      return null;
    });
  };

  const handleEnter = (id: ToolbarButtonId, e: ReactPointerEvent) => {
    trackPointer(e);
    if (tooltip || Date.now() - hiddenAtRef.current < TOOLTIP_LINGER_MS) {
      showTooltip(id);
      return;
    }
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      showTooltip(id);
    }, TOOLTIP.delayMs);
  };

  const press = (button: ToolbarButton) => {
    hideTooltip();
    if (isDisabled(button.id)) return;
    if (isToolId(button.id)) onSelectTool(button.id);
    else onAction(button.id);
  };

  const tooltipButton = tooltip
    ? TOOLBAR_LAYOUT.buttons.find((button) => button.id === tooltip.id)
    : undefined;
  const top = (BAR.height - TOOLBAR.buttonSize) / 2;

  return (
    <StageWidget left={box.left} top={box.top} scale={scale} testId="snapshot-toolbar" className="z-30">
      <div ref={rootRef}>
        <BarSurface width={TOOLBAR.width} role="toolbar" label={t('snapshot.toolbar_label')}>
          <div
            data-testid="snapshot-toolbar-grip"
            aria-hidden="true"
            className="absolute"
            style={{
              left: TOOLBAR.gripCenter - 8,
              top: 6,
              width: 16,
              height: 28,
              cursor: 'move',
            }}
            onPointerDown={onGripPointerDown}
          >
            <svg
              aria-hidden="true"
              className="absolute block"
              style={{ left: 4.5, top: 5 }}
              width="8"
              height="18"
              viewBox="0 0 8 18"
              fill={BAR.ink}
            >
              {[1.5, 6.5, 11.5, 16.5].map((cy) => (
                <g key={cy}>
                  <circle cx="1.5" cy={cy} r="1.3" />
                  <circle cx="6.5" cy={cy} r="1.3" />
                </g>
              ))}
            </svg>
          </div>

          {TOOLBAR_LAYOUT.separators.map((center) => (
            <BarSeparator key={center} center={center} height={TOOLBAR.separatorHeight} />
          ))}

          {TOOLBAR_LAYOUT.buttons.map((button) => {
            const tool = isToolId(button.id);
            const disabled = isDisabled(button.id);
            const active = tool && button.id === activeTool;
            const color = disabled
              ? BAR.muted
              : active
                ? ACCENT
                : button.id === 'exit'
                  ? TOOLBAR.exitColor
                  : button.id === 'copy'
                    ? TOOLBAR.copyColor
                    : BAR.ink;
            return (
              <button
                key={button.id}
                type="button"
                data-testid={`snapshot-${tool ? 'tool' : 'action'}-${button.id}`}
                aria-label={labelOf(button.id)}
                aria-pressed={tool ? active : undefined}
                aria-disabled={disabled}
                aria-keyshortcuts={button.shortcut?.join('+').replace('Ctrl', 'Control')}
                className={`absolute flex items-center justify-center border-0 p-0 outline-none ${
                  disabled ? 'cursor-default' : 'cursor-pointer hover:bg-[#E0E2E4]'
                }`}
                style={{
                  left: button.center - TOOLBAR.buttonSize / 2,
                  top,
                  width: TOOLBAR.buttonSize,
                  height: TOOLBAR.buttonSize,
                  borderRadius: TOOLBAR.buttonRadius,
                  color,
                  backgroundColor: active ? BAR.muted : undefined,
                }}
                // Keeps the keyboard focus where it is, such as in a text being written.
                onMouseDown={(e) => e.preventDefault()}
                onPointerEnter={(e) => handleEnter(button.id, e)}
                onPointerMove={trackPointer}
                onPointerLeave={hideTooltip}
                onClick={() => press(button)}
              >
                <ToolbarIcon id={button.id} />
              </button>
            );
          })}

          {tooltip && tooltipButton && (
            <div
              role="tooltip"
              data-testid="snapshot-toolbar-tip"
              className="pointer-events-none absolute z-10 box-border whitespace-nowrap text-white"
              style={{
                left: tooltip.left,
                top: tooltip.top,
                height: TOOLTIP.height,
                paddingInline: TOOLTIP.paddingX,
                fontSize: TOOLTIP.fontSize,
                lineHeight: `${TOOLTIP.height}px`,
                backgroundColor: TOOLTIP.background,
                boxShadow: '3px 3px 5px rgba(0, 0, 0, 0.45)',
              }}
            >
              {tooltipButton.shortcut
                ? t('snapshot.tip_shortcut', {
                    label: labelOf(tooltip.id),
                    keys: tooltipButton.shortcut.join('+'),
                  })
                : labelOf(tooltip.id)}
            </div>
          )}
        </BarSurface>
      </div>
    </StageWidget>
  );
}
