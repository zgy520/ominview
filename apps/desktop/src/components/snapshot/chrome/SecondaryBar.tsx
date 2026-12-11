import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ARROW_STYLES, type ArrowStyle } from '../model/elements';
import type { WidgetBox } from '../model/placement';
import {
  MODE_BUTTON_PITCH,
  WATERMARK_FIELD_WIDTH,
  type SecondaryBarLayout,
  type SecondaryControl,
} from '../model/toolbar';
import {
  clampWatermarkText,
  type SettingsChange,
  type SettingsToolId,
  type ToolSettings,
} from '../model/toolSettings';
import { browserMeasurer, TEXT_FONT_FAMILY } from '../render/text';
import {
  ACCENT,
  BAR,
  MOSAIC,
  OPACITY,
  PALETTE,
  SECONDARY_BAR,
  STROKE_WIDTH,
  TEXT_SIZES_PT,
  TOOLBAR,
} from '../tokens';
import { BarSlider } from './BarSlider';
import { BarSeparator, BarSurface } from './BarSurface';
import { StageWidget } from './StageWidget';
import {
  ArrowStyleIcon,
  BoxSelectIcon,
  CaretIcon,
  CheckIcon,
  ClearIcon,
  SmearIcon,
  TextFillIcon,
  ToolbarIcon,
} from './ToolbarIcons';

/** The lists a settings bar can open. */
export type SettingsMenu = 'arrowStyle' | 'fontSize';

/** Size of the word in front of an opacity slider. */
const OPACITY_LABEL_FONT_PX = 14;

/**
 * Width of the word in front of an opacity slider as it is drawn. The layout of the bar needs
 * it: what follows the word starts where the word ends, whatever the language.
 */
export function opacityLabelWidth(label: string): number {
  return browserMeasurer.width(`${OPACITY_LABEL_FONT_PX}px ${TEXT_FONT_FAMILY}`, label);
}

const ARROW_STYLE_LABELS: Record<ArrowStyle, string> = {
  line: 'snapshot.arrow_style_line',
  wave: 'snapshot.arrow_style_wave',
  arrow: 'snapshot.arrow_style_arrow',
  bold: 'snapshot.arrow_style_bold',
};

interface SecondaryBarProps {
  tool: SettingsToolId;
  settings: ToolSettings;
  /** Where the controls of this tool stand; the host needs it for the bar's width as well. */
  layout: SecondaryBarLayout;
  /** The bar's box in stage pixels. */
  box: WidgetBox;
  /** Scaling of the monitor it is on. */
  scale: number;
  /** Lists open upward: there is no room for them under the bar. */
  dropUp: boolean;
  openMenu: SettingsMenu | null;
  onOpenMenu: (menu: SettingsMenu | null) => void;
  /** `commit` is false while a slider is being dragged and true once the value stands. */
  onChange: (change: SettingsChange, commit: boolean) => void;
}

function isLight(color: string): boolean {
  return color.toUpperCase() === '#FFFFFF' || color.toUpperCase() === '#FFCC00';
}

function ColorSwatches({
  x,
  value,
  label,
  onPick,
}: {
  x: number;
  value: string;
  label: string;
  onPick: (color: string) => void;
}) {
  return (
    <div role="group" aria-label={label}>
      {PALETTE.map((color, idx) => {
        const chosen = color === value.toUpperCase();
        return (
          <button
            key={color}
            type="button"
            data-testid={`snapshot-color-${idx}`}
            aria-label={color}
            aria-pressed={chosen}
            className="absolute box-border flex cursor-pointer items-center justify-center p-0 outline-none"
            style={{
              left: x + idx * SECONDARY_BAR.swatchPitch,
              top: (BAR.height - SECONDARY_BAR.swatchSize) / 2,
              width: SECONDARY_BAR.swatchSize,
              height: SECONDARY_BAR.swatchSize,
              borderRadius: SECONDARY_BAR.swatchRadius,
              backgroundColor: color,
              border: color === '#FFFFFF' ? `2px solid ${BAR.muted}` : '0',
              color: isLight(color) ? BAR.ink : '#FFFFFF',
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(color)}
          >
            {chosen && <CheckIcon />}
          </button>
        );
      })}
    </div>
  );
}

interface DropdownProps<T extends string | number> {
  x: number;
  testId: string;
  label: string;
  value: T;
  options: readonly T[];
  itemHeight: number;
  open: boolean;
  dropUp: boolean;
  onToggle: (open: boolean) => void;
  onPick: (value: T) => void;
  renderOption: (value: T) => ReactNode;
  optionLabel: (value: T) => string;
}

/** A field showing the current choice; pressing it opens the list of all choices. */
function Dropdown<T extends string | number>({
  x,
  testId,
  label,
  value,
  options,
  itemHeight,
  open,
  dropUp,
  onToggle,
  onPick,
  renderOption,
  optionLabel,
}: DropdownProps<T>) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onToggleRef = useRef(onToggle);
  onToggleRef.current = onToggle;

  // A press anywhere else closes the list.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      onToggleRef.current(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);

  const fieldTop = (BAR.height - SECONDARY_BAR.dropdownHeight) / 2;
  const listHeight = options.length * itemHeight;

  return (
    <div ref={rootRef}>
      <button
        type="button"
        data-testid={testId}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="absolute box-border flex cursor-pointer items-center justify-between border-0 bg-white outline-none"
        style={{
          left: x,
          top: fieldTop,
          width: SECONDARY_BAR.dropdownWidth,
          height: SECONDARY_BAR.dropdownHeight,
          paddingInline: 8,
          // Drawn inside the field, so that a thicker outline does not move what it holds.
          boxShadow: open ? `inset 0 0 0 2px ${ACCENT}` : `inset 0 0 0 1px ${BAR.muted}`,
          borderRadius: 4,
          color: BAR.ink,
          fontSize: 14,
        }}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onToggle(!open)}
      >
        <span className="flex items-center">{renderOption(value)}</span>
        <span style={{ color: '#8F959E' }}>
          <CaretIcon />
        </span>
      </button>
      {open && (
        <div
          role="listbox"
          aria-label={label}
          data-testid={`${testId}-list`}
          className="absolute z-10 flex flex-col bg-white"
          style={{
            left: x,
            top: dropUp ? fieldTop - listHeight + 1 : fieldTop + SECONDARY_BAR.dropdownHeight - 1,
            width: SECONDARY_BAR.dropdownWidth,
            height: listHeight,
            // Falls away from the field, so that it does not shade what the field shows.
            boxShadow: dropUp
              ? '2px -6px 12px -4px rgba(0, 0, 0, 0.45)'
              : '2px 6px 12px -4px rgba(0, 0, 0, 0.45)',
          }}
        >
          {options.map((option) => {
            const chosen = option === value;
            return (
              <button
                key={option}
                type="button"
                role="option"
                aria-selected={chosen}
                aria-label={optionLabel(option)}
                data-testid={`${testId}-option-${option}`}
                className={`box-border flex shrink-0 cursor-pointer items-center justify-between border-0 p-0 outline-none ${
                  chosen ? '' : 'bg-transparent hover:bg-[#F2F3F5]'
                }`}
                style={{
                  // The marked entry is a rounded block, a little smaller than its row.
                  width: SECONDARY_BAR.dropdownWidth - 8,
                  height: itemHeight - 3,
                  marginInline: 4,
                  marginTop: 1,
                  marginBottom: 2,
                  paddingInline: 6,
                  borderRadius: 4,
                  color: BAR.ink,
                  fontSize: 14,
                  backgroundColor: chosen ? BAR.muted : undefined,
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onPick(option);
                  onToggle(false);
                }}
              >
                <span className="flex items-center">{renderOption(option)}</span>
                {chosen && <CheckIcon />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface ToggleProps {
  x: number;
  testId: string;
  label: string;
  pressed: boolean;
  onPress: () => void;
  children: ReactNode;
}

/** A button of a settings bar that is either on or off. */
function Toggle({ x, testId, label, pressed, onPress, children }: ToggleProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      aria-pressed={pressed}
      className={`absolute flex cursor-pointer items-center justify-center border-0 p-0 outline-none ${
        pressed ? '' : 'bg-transparent hover:bg-[#E0E2E4]'
      }`}
      style={{
        left: x,
        top: (BAR.height - TOOLBAR.buttonSize) / 2,
        width: TOOLBAR.buttonSize,
        height: TOOLBAR.buttonSize,
        borderRadius: TOOLBAR.buttonRadius,
        color: pressed ? ACCENT : BAR.ink,
        backgroundColor: pressed ? BAR.muted : undefined,
      }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPress}
    >
      {children}
    </button>
  );
}

/** The words of the watermark: one line, with a button that empties it. */
function WatermarkField({
  x,
  value,
  label,
  clearLabel,
  onChange,
}: {
  x: number;
  value: string;
  label: string;
  clearLabel: string;
  onChange: (text: string) => void;
}) {
  const height = 28;
  const outline = 2;
  // While an input method composes, the field holds letters that are not yet the words.
  const [composing, setComposing] = useState<string | null>(null);
  const shownValue = composing ?? value;
  return (
    <div
      className="absolute box-border flex items-center"
      style={{
        left: x,
        top: (BAR.height - height) / 2,
        width: WATERMARK_FIELD_WIDTH,
        height,
        // Drawn inside the field, like the outline of the lists.
        boxShadow: `inset 0 0 0 ${outline}px ${BAR.muted}`,
        borderRadius: 4,
      }}
    >
      <input
        data-testid="snapshot-watermark-text"
        aria-label={label}
        placeholder={label}
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={shownValue}
        className="box-border block h-full min-w-0 flex-1 border-0 bg-transparent outline-none"
        style={{
          paddingInlineStart: outline + 8,
          paddingInlineEnd: 8,
          // The words sit a pixel below the middle of the field.
          paddingTop: 2,
          fontSize: 16,
          color: BAR.ink,
        }}
        onCompositionStart={(e) => setComposing(e.currentTarget.value)}
        onCompositionEnd={(e) => {
          setComposing(null);
          onChange(clampWatermarkText(e.currentTarget.value));
        }}
        onChange={(e) => {
          if (composing !== null) setComposing(e.target.value);
          else onChange(clampWatermarkText(e.target.value));
        }}
        onKeyDown={(e) => {
          // While an input method composes, its keys are not ours.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter' || e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.blur();
          }
        }}
      />
      {shownValue !== '' && (
        <button
          type="button"
          data-testid="snapshot-watermark-clear"
          aria-label={clearLabel}
          className="flex shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 outline-none"
          style={{ color: BAR.ink, marginInlineEnd: outline + 8 }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setComposing(null);
            onChange('');
          }}
        >
          <ClearIcon />
        </button>
      )}
    </div>
  );
}

/**
 * The settings of the active tool, in a bar beside the toolbar: line width and color, the
 * style of an arrow, size and filling of text, how pixelation, highlight and watermark look.
 */
export function SecondaryBar({
  tool,
  settings,
  layout,
  box,
  scale,
  dropUp,
  openMenu,
  onOpenMenu,
  onChange,
}: SecondaryBarProps) {
  const { t } = useTranslation();
  const percent = (value: number) => `${Math.round(value * 100)}%`;

  const controlFor = (control: SecondaryControl): ReactNode => {
    switch (control.kind) {
      case 'separator':
        return (
          <BarSeparator
            key={`separator-${control.x}`}
            center={control.x + 1}
            height={SECONDARY_BAR.separatorHeight}
          />
        );
      case 'thickness': {
        if (tool !== 'rect' && tool !== 'ellipse' && tool !== 'arrow' && tool !== 'pen') return null;
        const current = settings[tool];
        return (
          <BarSlider
            key="thickness"
            x={control.x}
            testId="snapshot-thickness"
            label={t('snapshot.line_width')}
            min={STROKE_WIDTH.min}
            max={STROKE_WIDTH.max}
            step={1}
            value={current.width}
            dots={current.color}
            onChange={(width, commit) => onChange({ width }, commit)}
          />
        );
      }
      case 'swatches': {
        if (tool === 'mosaic' || tool === 'highlight') return null;
        return (
          <ColorSwatches
            key="swatches"
            x={control.x}
            value={settings[tool].color}
            label={t('snapshot.color')}
            onPick={(color) => onChange({ color }, true)}
          />
        );
      }
      case 'arrowStyle':
        return (
          <Dropdown
            key="arrowStyle"
            x={control.x}
            testId="snapshot-arrow-style"
            label={t('snapshot.arrow_style')}
            value={settings.arrow.style}
            options={ARROW_STYLES}
            itemHeight={SECONDARY_BAR.arrowItemHeight}
            open={openMenu === 'arrowStyle'}
            dropUp={dropUp}
            onToggle={(open) => onOpenMenu(open ? 'arrowStyle' : null)}
            onPick={(style) => onChange({ style }, true)}
            renderOption={(style) => <ArrowStyleIcon style={style} />}
            optionLabel={(style) => t(ARROW_STYLE_LABELS[style])}
          />
        );
      case 'fontSize':
        return (
          <Dropdown
            key="fontSize"
            x={control.x}
            testId="snapshot-font-size"
            label={t('snapshot.text_size')}
            value={settings.text.fontPt}
            options={TEXT_SIZES_PT}
            itemHeight={SECONDARY_BAR.textItemHeight}
            open={openMenu === 'fontSize'}
            dropUp={dropUp}
            onToggle={(open) => onOpenMenu(open ? 'fontSize' : null)}
            onPick={(fontPt) => onChange({ fontPt }, true)}
            renderOption={(fontPt) => String(fontPt)}
            optionLabel={(fontPt) => String(fontPt)}
          />
        );
      case 'fill':
        return (
          <Toggle
            key="fill"
            x={control.x - 0.5}
            testId="snapshot-text-fill"
            label={t('snapshot.text_fill')}
            pressed={settings.text.fill}
            onPress={() => onChange({ fill: !settings.text.fill }, true)}
          >
            <TextFillIcon />
          </Toggle>
        );
      case 'block':
        return (
          <BarSlider
            key="block"
            x={control.x}
            testId="snapshot-mosaic-block"
            label={t('snapshot.mosaic_block')}
            min={MOSAIC.min}
            max={MOSAIC.max}
            step={1}
            value={settings.mosaic.block}
            dots={ACCENT}
            onChange={(block, commit) => onChange({ block }, commit)}
          />
        );
      case 'mosaicMode':
        return (
          <div key="mosaicMode" role="group" aria-label={t('snapshot.mosaic_mode')}>
            <Toggle
              x={control.x}
              testId="snapshot-mosaic-smear"
              label={t('snapshot.mosaic_smear')}
              pressed={settings.mosaic.mode === 'smear'}
              onPress={() => onChange({ mode: 'smear' }, true)}
            >
              <SmearIcon />
            </Toggle>
            <Toggle
              x={control.x + MODE_BUTTON_PITCH}
              testId="snapshot-mosaic-box"
              label={t('snapshot.mosaic_box')}
              pressed={settings.mosaic.mode === 'box'}
              onPress={() => onChange({ mode: 'box' }, true)}
            >
              <BoxSelectIcon />
            </Toggle>
          </div>
        );
      case 'highlightShape':
        return (
          <div key="highlightShape" role="group" aria-label={t('snapshot.highlight_shape')}>
            <Toggle
              x={control.x}
              testId="snapshot-highlight-rect"
              label={t('snapshot.tool_rect')}
              pressed={settings.highlight.shape === 'rect'}
              onPress={() => onChange({ shape: 'rect' }, true)}
            >
              <ToolbarIcon id="rect" />
            </Toggle>
            <Toggle
              x={control.x + MODE_BUTTON_PITCH}
              testId="snapshot-highlight-ellipse"
              label={t('snapshot.tool_ellipse')}
              pressed={settings.highlight.shape === 'ellipse'}
              onPress={() => onChange({ shape: 'ellipse' }, true)}
            >
              <ToolbarIcon id="ellipse" />
            </Toggle>
          </div>
        );
      case 'opacityLabel':
        return (
          <span
            key="opacityLabel"
            aria-hidden="true"
            className="absolute whitespace-nowrap"
            style={{
              left: control.x,
              // The word sits a pixel below the middle of the bar.
              top: 1,
              lineHeight: `${BAR.height}px`,
              // Exactly the font the width of the word was measured in.
              fontSize: OPACITY_LABEL_FONT_PX,
              fontFamily: TEXT_FONT_FAMILY,
              fontWeight: 400,
              fontFeatureSettings: 'normal',
              letterSpacing: 'normal',
              color: BAR.ink,
            }}
          >
            {t('snapshot.opacity')}
          </span>
        );
      case 'opacity': {
        // For a highlight the slider says how dark its surroundings get.
        const value = tool === 'highlight' ? settings.highlight.dim : settings.watermark.opacity;
        return (
          <BarSlider
            key="opacity"
            x={control.x}
            testId="snapshot-opacity"
            label={t('snapshot.opacity')}
            min={OPACITY.min}
            max={OPACITY.max}
            step={OPACITY.step}
            value={value}
            valueText={percent(value)}
            onChange={(next, commit) =>
              onChange(tool === 'highlight' ? { dim: next } : { opacity: next }, commit)
            }
          />
        );
      }
      case 'watermarkText':
        return (
          <WatermarkField
            key="watermarkText"
            x={control.x}
            value={settings.watermark.text}
            label={t('snapshot.watermark_text')}
            clearLabel={t('snapshot.watermark_clear')}
            onChange={(text) => onChange({ text }, true)}
          />
        );
    }
  };

  return (
    <StageWidget
      left={box.left}
      top={box.top}
      scale={scale}
      testId="snapshot-settings-bar"
      // An open list lies over everything else on the stage.
      className={openMenu ? 'z-40' : 'z-30'}
    >
      <BarSurface width={layout.width} role="group" label={t('snapshot.settings_label')}>
        <div data-tool={tool}>{layout.controls.map(controlFor)}</div>
      </BarSurface>
    </StageWidget>
  );
}
