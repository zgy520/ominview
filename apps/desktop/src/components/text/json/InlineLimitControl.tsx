import { useTranslation } from 'react-i18next';
import { setInlineLimit, useInlineLimit } from '../structuredViewPrefs';
import {
  effectiveInlineLimit,
  formatByteSize,
  INLINE_LIMIT_OPTIONS,
  isInlineLimit,
} from '../utils/jsonValueFormat';

interface InlineLimitControlProps {
  /** Hard cap of the hosting view (non-virtualized views); omitted when the view has none. */
  viewMax?: number;
}

/**
 * Compact toolbar selector for the inline character limit. The value is global: changing it
 * here updates every JSON tree / table that is open.
 */
export function InlineLimitControl({ viewMax }: InlineLimitControlProps) {
  const { t, i18n } = useTranslation('common');
  const chosen = useInlineLimit();
  const effective = effectiveInlineLimit(chosen, viewMax);
  const capped = effective < chosen;
  const numberFormat = new Intl.NumberFormat(i18n.language);

  return (
    <label
      data-testid="inline-limit-control"
      title={t('text_viewer.json_inline_limit_hint')}
      className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--ov-muted)]"
    >
      <span>{t('text_viewer.json_inline_limit_label')}</span>
      <select
        data-testid="inline-limit-select"
        value={chosen}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (isInlineLimit(next)) setInlineLimit(next);
        }}
        className="ov-select-compact ov-num cursor-pointer rounded bg-transparent px-1 py-0.5 font-mono text-[11px] font-medium text-[var(--ov-fg)] outline-none transition-colors hover:bg-[var(--ov-accent-soft)]"
      >
        {INLINE_LIMIT_OPTIONS.map((option) => (
          <option
            key={option}
            value={option}
            className="bg-[var(--ov-popover-bg)] text-[var(--ov-popover-fg)]"
          >
            {numberFormat.format(option)}
          </option>
        ))}
      </select>
      {capped && (
        <span
          data-testid="inline-limit-capped"
          className="rounded bg-[var(--ov-surface)] px-1.5 py-0.5 text-[10px] text-[var(--ov-log-warn)]"
        >
          {t('text_viewer.json_inline_limit_capped', { count: effective })}
        </span>
      )}
    </label>
  );
}

interface ValueSizeBadgeProps {
  /** Number of characters of the value that the row actually shows. */
  shownChars: number;
  /** Total size of the value in bytes. */
  totalBytes: number;
  testId?: string;
}

/** Size marker placed right after a key when its value is cut on the row (e.g. `18.4 KB`). */
export function ValueSizeBadge({ shownChars, totalBytes, testId }: ValueSizeBadgeProps) {
  const { t, i18n } = useTranslation('common');
  const size = formatByteSize(totalBytes, i18n.language);
  return (
    <span
      data-testid={testId}
      title={t('text_viewer.json_value_cut_hint', { shown: shownChars, size })}
      className="ov-num me-1.5 shrink-0 rounded bg-[var(--ov-surface)] px-1 font-sans text-[10px] text-[var(--ov-muted)]"
    >
      {size}
    </span>
  );
}
