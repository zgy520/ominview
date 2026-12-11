import { describe, expect, it } from 'vitest';
import {
  formatFileSize,
  formatLanguageName,
  formatList,
  formatPercent,
} from '../components/epub/epubFormat';
import { computeFontStack, parsePersistedEpubState } from '../components/epub/epubPagination';
import {
  reconcileSavedWritingMode,
  resolveBookLayout,
  resolveLanguageDirection,
} from '../components/epub/epubWritingMode';
import type { EpubFontFamily } from '../types/epub';

const book = (overrides: Partial<Parameters<typeof resolveBookLayout>[0]>) => ({
  language: 'en',
  page_progression: 'ltr',
  writing_mode_hint: null,
  direction_hint: null,
  ...overrides,
});

describe('EPUB writing-mode detection', () => {
  it('reads text direction from CLDR via Intl, without any language list', () => {
    expect(resolveLanguageDirection('ar')).toBe('rtl');
    expect(resolveLanguageDirection('he-IL')).toBe('rtl');
    expect(resolveLanguageDirection('fa')).toBe('rtl');
    expect(resolveLanguageDirection('ja')).toBe('ltr');
    expect(resolveLanguageDirection('zh-Hant')).toBe('ltr');
    expect(resolveLanguageDirection('')).toBeNull();
    expect(resolveLanguageDirection(undefined)).toBeNull();
    expect(resolveLanguageDirection('not a tag!')).toBeNull();
  });

  it('keeps right-to-left scripts horizontal and infers vertical only for other scripts', () => {
    // RTL progression for a right-to-left script is horizontal RTL, never vertical.
    expect(resolveBookLayout(book({ language: 'ar', page_progression: 'rtl' }))).toEqual({
      writingMode: 'horizontal',
      direction: 'rtl',
    });
    expect(resolveBookLayout(book({ language: 'he', page_progression: 'rtl' }))).toEqual({
      writingMode: 'horizontal',
      direction: 'rtl',
    });
    // RTL progression for a left-to-right script means top-to-bottom (CJK) writing.
    expect(resolveBookLayout(book({ language: 'zh-Hant', page_progression: 'rtl' }))).toEqual({
      writingMode: 'vertical',
      direction: 'ltr',
    });
    // Unknown language keeps the previous behaviour.
    expect(resolveBookLayout(book({ language: '', page_progression: 'rtl' })).writingMode).toBe(
      'vertical',
    );
    expect(resolveBookLayout(book({ language: 'en', page_progression: 'ltr' }))).toEqual({
      writingMode: 'horizontal',
      direction: 'ltr',
    });
  });

  it('lets the writing mode the publication declares win over inference', () => {
    // EBPAJ horizontal Japanese book whose shared stylesheet also contains vertical rules.
    expect(
      resolveBookLayout(
        book({ language: 'ja', page_progression: 'rtl', writing_mode_hint: 'horizontal-tb' }),
      ).writingMode,
    ).toBe('horizontal');
    expect(
      resolveBookLayout(book({ language: 'ja', writing_mode_hint: 'vertical-rl' })).writingMode,
    ).toBe('vertical');
    // vertical-lr is not rendered vertically yet.
    expect(
      resolveBookLayout(book({ language: 'mn-Mong', writing_mode_hint: 'vertical-lr' })).writingMode,
    ).toBe('horizontal');
    // A declared direction beats the language default; the runtime lookup can be injected.
    expect(resolveBookLayout(book({ language: 'en', direction_hint: 'rtl' })).direction).toBe('rtl');
    expect(resolveBookLayout(book({ language: 'xx', page_progression: 'rtl' }), 'rtl')).toEqual({
      writingMode: 'horizontal',
      direction: 'rtl',
    });
  });

  it('reconciles saved states: hand-picked modes stay, auto ones follow detection, legacy RTL-vertical is fixed', () => {
    const horizontalRtl = { writingMode: 'horizontal', direction: 'rtl' } as const;
    const vertical = { writingMode: 'vertical', direction: 'ltr' } as const;
    expect(
      reconcileSavedWritingMode({ writingMode: 'vertical', writingModeSource: 'user' }, horizontalRtl),
    ).toBeNull();
    expect(
      reconcileSavedWritingMode({ writingMode: 'vertical', writingModeSource: 'auto' }, horizontalRtl),
    ).toBe('horizontal');
    expect(
      reconcileSavedWritingMode({ writingMode: 'horizontal', writingModeSource: 'auto' }, vertical),
    ).toBe('vertical');
    expect(reconcileSavedWritingMode({ writingMode: 'vertical' }, horizontalRtl)).toBe('horizontal');
    // Legacy states for other books are left alone (we cannot tell a hand-picked mode apart).
    expect(
      reconcileSavedWritingMode(
        { writingMode: 'vertical' },
        { writingMode: 'horizontal', direction: 'ltr' },
      ),
    ).toBeNull();
    expect(reconcileSavedWritingMode({ writingMode: 'horizontal' }, vertical)).toBeNull();
  });

  it('round-trips the writing-mode source through persisted view state', () => {
    expect(parsePersistedEpubState({ writingMode: 'vertical', writingModeSource: 'user' })).toMatchObject(
      { writingMode: 'vertical', writingModeSource: 'user' },
    );
    expect(parsePersistedEpubState({ writingMode: 'vertical' })?.writingModeSource).toBeUndefined();
    expect(
      parsePersistedEpubState({ writingMode: 'vertical', writingModeSource: 'bogus' })
        ?.writingModeSource,
    ).toBeUndefined();
  });
});

describe('EPUB font stacks', () => {
  it('names only Latin families so CJK glyph shapes follow the content language', () => {
    const families: EpubFontFamily[] = ['serif', 'sans', 'system_sans', 'mono'];
    for (const family of families) {
      const stack = computeFontStack(family) ?? '';
      expect(stack).not.toMatch(/YaHei|PingFang|SimSun|Songti|JhengHei|CJK|Gothic|Mincho/);
      expect(stack).toMatch(/(serif|sans-serif|monospace)$/);
    }
    // The publisher option leaves the article unstyled so the book's own body font applies.
    expect(computeFontStack('publisher')).toBeUndefined();
  });
});

describe('EPUB locale formatting', () => {
  it('formats percentages, sizes, lists and language names with Intl', () => {
    expect(formatPercent('en', 42)).toBe('42%');
    expect(formatPercent('de', 42).replace(/\s/g, ' ')).toBe('42 %');
    expect(formatFileSize('en', 512)).toBe('512 byte');
    expect(formatFileSize('en', 5562)).toBe('5.4 kB');
    expect(formatFileSize('fr', 3 * 1024 * 1024)).toMatch(/^3\sMo$/);
    expect(formatList('en', ['Systems', 'Rust'])).toBe('Systems and Rust');
    expect(formatLanguageName('en', 'ar')).toBe('Arabic');
    expect(formatLanguageName('en', 'not a tag!')).toBe('not a tag!');
  });
});
