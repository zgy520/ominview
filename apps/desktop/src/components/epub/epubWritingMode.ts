import type {
  EpubBookInfo,
  EpubTabViewState,
  EpubTextDirection,
  EpubWritingMode,
} from '../../types/epub';

export interface EpubAutoLayout {
  writingMode: EpubWritingMode;
  /** Inline direction of the book text; always `ltr` for vertical books. */
  direction: EpubTextDirection;
}

type BookLayoutSignals = Pick<
  EpubBookInfo,
  'language' | 'page_progression' | 'writing_mode_hint' | 'direction_hint'
>;

interface TextInfo {
  direction?: string;
}

type LocaleWithTextInfo = Intl.Locale & {
  getTextInfo?: () => TextInfo;
  textInfo?: TextInfo;
};

/**
 * CLDR character order of a BCP 47 tag via `Intl.Locale` text info, or `null` when the tag is
 * missing/invalid or the runtime lacks the API. No language list is hardcoded here.
 */
export function resolveLanguageDirection(tag: string | null | undefined): EpubTextDirection | null {
  const trimmed = tag?.trim();
  if (!trimmed) return null;
  try {
    const locale = new Intl.Locale(trimmed) as LocaleWithTextInfo;
    const info = typeof locale.getTextInfo === 'function' ? locale.getTextInfo() : locale.textInfo;
    return info?.direction === 'rtl' || info?.direction === 'ltr' ? info.direction : null;
  } catch {
    return null;
  }
}

function asDirection(value: string | null | undefined): EpubTextDirection | null {
  return value === 'rtl' || value === 'ltr' ? value : null;
}

/**
 * Layout a book asks for, strongest signal first:
 * 1. the writing mode the publication declares (OPF meta or root styling, reported by the core);
 * 2. otherwise right-to-left page progression for a book whose text does not run right-to-left
 *    means vertical writing (CJK and other top-to-bottom scripts);
 * 3. otherwise horizontal.
 *
 * Only `vertical-rl` is rendered vertically; `vertical-lr` falls back to horizontal.
 */
export function resolveBookLayout(
  book: BookLayoutSignals,
  languageDirection: EpubTextDirection | null = resolveLanguageDirection(book.language),
): EpubAutoLayout {
  const direction = asDirection(book.direction_hint) ?? languageDirection ?? 'ltr';
  let writingMode: EpubWritingMode;
  if (book.writing_mode_hint === 'vertical-rl') {
    writingMode = 'vertical';
  } else if (book.writing_mode_hint) {
    writingMode = 'horizontal';
  } else {
    writingMode = book.page_progression === 'rtl' && direction !== 'rtl' ? 'vertical' : 'horizontal';
  }
  return { writingMode, direction: writingMode === 'vertical' ? 'ltr' : direction };
}

/**
 * Writing mode to apply when a saved reading state exists, or `null` to keep the saved one.
 *
 * - A mode the reader chose by hand is kept.
 * - A mode chosen automatically follows the current detection.
 * - States saved before the source was recorded are kept, except a vertical layout for a book
 *   whose text runs right-to-left: no script is set that way, so it was always a misdetection.
 */
export function reconcileSavedWritingMode(
  saved: Pick<EpubTabViewState, 'writingMode' | 'writingModeSource'>,
  auto: EpubAutoLayout,
): EpubWritingMode | null {
  if (saved.writingModeSource === 'user') return null;
  if (saved.writingModeSource === 'auto') {
    return saved.writingMode === auto.writingMode ? null : auto.writingMode;
  }
  if (saved.writingMode === 'vertical' && auto.writingMode === 'horizontal' && auto.direction === 'rtl') {
    return 'horizontal';
  }
  return null;
}
