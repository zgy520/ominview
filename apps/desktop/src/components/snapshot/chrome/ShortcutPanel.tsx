import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import type { StageMonitor } from '../model/frame';
import { placeShortcutPanel } from '../model/placement';
import { SHORTCUT_PANEL } from '../tokens';
import { StageWidget } from './StageWidget';

/** `framing`: aiming; `selected`: a selection stands; `tool`: a drawing tool is active. */
export type ShortcutStage = 'framing' | 'selected' | 'tool';

interface ShortcutRow {
  id: string;
  /** Key caps, left to right. */
  keys: string[];
  /** Pressed together (joined by a plus sign) rather than alternatives. */
  combo: boolean;
  /** What the mouse does after the keys, shown as a pictogram: drag with the left button, or turn the wheel. */
  mouse?: 'drag' | 'wheel';
  /** Dictionary key of the description. */
  labelKey: string;
}

/** The rows of the panel, top to bottom. */
export function shortcutRows(stage: ShortcutStage): ShortcutRow[] {
  const pointer: ShortcutRow = {
    id: 'pointer',
    keys: ['W', 'A', 'S', 'D'],
    combo: false,
    labelKey: 'snapshot.hint_move_pointer',
  };
  const constrain: ShortcutRow = {
    id: 'constrain',
    keys: ['Shift'],
    combo: true,
    mouse: 'drag',
    labelKey: 'snapshot.hint_constrain',
  };
  if (stage === 'tool') {
    return [
      pointer,
      { id: 'undo', keys: ['Ctrl', 'Z'], combo: true, labelKey: 'snapshot.hint_undo' },
      { id: 'delete', keys: ['Delete'], combo: false, labelKey: 'snapshot.hint_delete' },
      { id: 'force', keys: ['Ctrl'], combo: true, mouse: 'drag', labelKey: 'snapshot.hint_force_draw' },
      constrain,
      { id: 'wheel', keys: [], combo: false, mouse: 'wheel', labelKey: 'snapshot.hint_wheel' },
    ];
  }
  const rows: ShortcutRow[] = [pointer];
  if (stage === 'selected') {
    rows.push({
      id: 'selection',
      keys: ['↑', '↓', '←', '→'],
      combo: false,
      labelKey: 'snapshot.hint_move_selection',
    });
  }
  rows.push(
    { id: 'magnifier', keys: ['Alt'], combo: false, labelKey: 'snapshot.hint_toggle_magnifier' },
    { id: 'copy', keys: ['Ctrl', 'C'], combo: true, labelKey: 'snapshot.hint_copy' },
    { id: 'save', keys: ['Ctrl', 'S'], combo: true, labelKey: 'snapshot.hint_save' },
    { id: 'pin', keys: ['Ctrl', 'T'], combo: true, labelKey: 'snapshot.hint_pin' },
    constrain,
  );
  return rows;
}

function KeyCap({ label }: { label: string }) {
  const single = Array.from(label).length === 1;
  return (
    <span
      className="box-border block shrink-0 text-center"
      style={{
        width: single ? SHORTCUT_PANEL.rowHeight : undefined,
        height: SHORTCUT_PANEL.rowHeight,
        paddingInline: single ? 0 : SHORTCUT_PANEL.keyPadding - 1,
        border: `1px solid ${SHORTCUT_PANEL.keyOutline}`,
        borderRadius: SHORTCUT_PANEL.keyRadius,
        lineHeight: `${SHORTCUT_PANEL.rowHeight - 2}px`,
      }}
    >
      {label}
    </span>
  );
}

/** The plus sign between two keys: nine wide, eight high, in the middle of the row. */
function Plus() {
  return (
    <svg
      aria-hidden="true"
      className="block shrink-0"
      width={SHORTCUT_PANEL.plusWidth}
      height={SHORTCUT_PANEL.rowHeight}
      viewBox="0 0 9 24"
      style={{ marginInline: SHORTCUT_PANEL.plusGap, color: SHORTCUT_PANEL.plusColor }}
    >
      <path d="M4 8h1v3h4v2H5v3H4v-3H0v-2h4z" fill="currentColor" />
    </svg>
  );
}

/** A mouse: with its left button filled in for a drag, or with its wheel marked. */
function MouseGlyph({ kind, label }: { kind: 'drag' | 'wheel'; label: string }) {
  return (
    <svg
      role="img"
      aria-label={label}
      className="block shrink-0 text-white"
      width={SHORTCUT_PANEL.mouseWidth}
      height={SHORTCUT_PANEL.rowHeight}
      viewBox="0 0 19 24"
      fill="none"
      // One opacity for the whole drawing, so that overlapping strokes do not add up.
      style={{ opacity: 0.4 }}
    >
      {kind === 'drag' && (
        <path d="M9.5 0.75A8.75 8.75 0 0 0 0.75 9.5V10H9.5z" fill="currentColor" />
      )}
      <rect x="0.75" y="0.75" width="17.5" height="22.5" rx="8.75" stroke="currentColor" strokeWidth="1.5" />
      {kind === 'drag' ? (
        <path d="M0.75 10h17.5M9.5 0.75V10" stroke="currentColor" strokeWidth="1.5" />
      ) : (
        <path d="M9.5 5v2M9.5 9v2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      )}
    </svg>
  );
}

interface ShortcutPanelProps {
  stage: ShortcutStage;
  /** The monitor the pointer is on. */
  monitor: StageMonitor;
}

/** The keyboard shortcuts of the current stage, in the bottom-left corner of the monitor. */
export function ShortcutPanel({ stage, monitor }: ShortcutPanelProps) {
  const { t } = useTranslation();
  const rows = shortcutRows(stage);
  const box = placeShortcutPanel(monitor, rows.length);

  return (
    <StageWidget
      left={box.left}
      top={box.top}
      scale={monitor.scale}
      testId="snapshot-shortcut-panel"
      className="pointer-events-none"
    >
      <div
        data-stage={stage}
        className="box-border grid w-max items-center text-white"
        style={{
          minWidth: SHORTCUT_PANEL.minWidth,
          paddingTop: SHORTCUT_PANEL.paddingTop,
          paddingBottom: SHORTCUT_PANEL.paddingBottom,
          paddingLeft: SHORTCUT_PANEL.keysRight - SHORTCUT_PANEL.keysWidth,
          paddingRight: SHORTCUT_PANEL.paddingRight,
          rowGap: SHORTCUT_PANEL.rowGap,
          columnGap: SHORTCUT_PANEL.textLeft - SHORTCUT_PANEL.keysRight,
          gridTemplateColumns: `minmax(${SHORTCUT_PANEL.keysWidth}px, max-content) max-content`,
          borderRadius: SHORTCUT_PANEL.radius,
          backgroundColor: SHORTCUT_PANEL.background,
          boxShadow: `inset 0 0 0 1px ${SHORTCUT_PANEL.outline}`,
          fontSize: SHORTCUT_PANEL.fontSize,
        }}
      >
        {rows.map((row) => (
          <Fragment key={row.id}>
            <div
              data-testid={`snapshot-shortcut-keys-${row.id}`}
              className="flex items-center justify-end"
              style={{
                height: SHORTCUT_PANEL.rowHeight,
                gap: row.combo ? 0 : SHORTCUT_PANEL.keyGap,
                fontSize: SHORTCUT_PANEL.keyFontSize,
              }}
            >
              {row.keys.map((key, idx) => (
                <Fragment key={key}>
                  {row.combo && idx > 0 && <Plus />}
                  <KeyCap label={key} />
                </Fragment>
              ))}
              {row.mouse && (
                <>
                  {row.keys.length > 0 && <Plus />}
                  <MouseGlyph
                    kind={row.mouse}
                    label={t(row.mouse === 'drag' ? 'snapshot.key_drag' : 'snapshot.key_wheel')}
                  />
                </>
              )}
            </div>
            <div
              data-testid={`snapshot-shortcut-label-${row.id}`}
              className="relative whitespace-nowrap"
              style={{ top: SHORTCUT_PANEL.textDrop, lineHeight: `${SHORTCUT_PANEL.rowHeight}px` }}
            >
              {t(row.labelKey)}
            </div>
          </Fragment>
        ))}
      </div>
    </StageWidget>
  );
}
