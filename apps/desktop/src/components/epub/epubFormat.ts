/**
 * Locale-aware number, size, list and language formatting for the EPUB reader (Intl only; no
 * hand-written units, separators or language names).
 */

export function formatInteger(locale: string, value: number): string {
  return new Intl.NumberFormat(locale).format(value);
}

export function formatDecimal(locale: string, value: number, maximumFractionDigits = 2): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value);
}

/** `percent` is 0–100. */
export function formatPercent(locale: string, percent: number): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(
    percent / 100,
  );
}

const SIZE_UNITS = ['kilobyte', 'megabyte', 'gigabyte'] as const;

export function formatFileSize(locale: string, bytes: number): string {
  if (bytes < 1024) {
    return new Intl.NumberFormat(locale, {
      style: 'unit',
      unit: 'byte',
      unitDisplay: 'short',
    }).format(bytes);
  }
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < SIZE_UNITS.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: SIZE_UNITS[unitIdx],
    unitDisplay: 'short',
    maximumFractionDigits: value < 10 ? 1 : 0,
  }).format(value);
}

export function formatList(locale: string, items: readonly string[]): string {
  return new Intl.ListFormat(locale, { type: 'conjunction', style: 'long' }).format(items);
}

/** Display name of a BCP 47 language tag in the UI language; the tag itself when unknown. */
export function formatLanguageName(locale: string, tag: string): string {
  const trimmed = tag.trim();
  if (!trimmed) return trimmed;
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(trimmed) ?? trimmed;
  } catch {
    return trimmed;
  }
}
