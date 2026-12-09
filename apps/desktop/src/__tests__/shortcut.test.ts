import { describe, expect, it } from 'vitest';
import { defaultManifest, initI18nWithManifest, loadDefaultDictionaries } from '../i18n';
import { DEFAULT_SNAPSHOT_SHORTCUT, matchesShortcut, parseShortcut } from '../utils/shortcut';

function keyEvent(init: Partial<KeyboardEventInit>) {
  return new KeyboardEvent('keydown', init);
}

describe('snapshot shortcut parsing and matching', () => {
  it('uses Alt+Shift+S as the default, clear of the Ctrl+Shift+A that DingTalk registers', () => {
    expect(DEFAULT_SNAPSHOT_SHORTCUT).toBe('Alt+Shift+S');
    expect(parseShortcut(DEFAULT_SNAPSHOT_SHORTCUT)).toEqual({
      ctrl: false,
      alt: true,
      shift: true,
      meta: false,
      key: 'S',
      code: 'KeyS',
    });
  });

  it('parses every form the desktop shell reports and rejects disabled or malformed input', () => {
    expect(parseShortcut('Ctrl+Alt+A')).toMatchObject({ ctrl: true, alt: true, key: 'A', code: 'KeyA' });
    expect(parseShortcut('ctrl + shift + 5')).toMatchObject({ ctrl: true, shift: true, key: '5', code: 'Digit5' });
    expect(parseShortcut('Win+Shift+S')).toMatchObject({ meta: true, shift: true, key: 'S' });
    expect(parseShortcut('F1')).toMatchObject({ ctrl: false, alt: false, key: 'F1', code: 'F1' });
    expect(parseShortcut('F12')).toMatchObject({ key: 'F12', code: 'F12' });
    expect(parseShortcut('PrintScreen')).toMatchObject({ key: 'PrintScreen', code: 'PrintScreen' });

    for (const raw of ['', 'off', 'Ctrl+Shift', 'Ctrl+A+B', 'F13', 'Ctrl+Space']) {
      expect(parseShortcut(raw)).toBeNull();
    }
  });

  it('matches the exact combination only', () => {
    const shortcut = parseShortcut('Alt+Shift+S')!;
    expect(matchesShortcut(keyEvent({ key: 'S', code: 'KeyS', altKey: true, shiftKey: true }), shortcut)).toBe(true);
    // Caps Lock flips the reported case.
    expect(matchesShortcut(keyEvent({ key: 's', code: 'KeyS', altKey: true, shiftKey: true }), shortcut)).toBe(true);

    expect(matchesShortcut(keyEvent({ key: 'S', code: 'KeyS', altKey: true }), shortcut)).toBe(false);
    expect(matchesShortcut(keyEvent({ key: 'S', code: 'KeyS', shiftKey: true }), shortcut)).toBe(false);
    expect(
      matchesShortcut(keyEvent({ key: 'S', code: 'KeyS', altKey: true, shiftKey: true, ctrlKey: true }), shortcut),
    ).toBe(false);
    expect(matchesShortcut(keyEvent({ key: 'A', code: 'KeyA', altKey: true, shiftKey: true }), shortcut)).toBe(false);

    const f1 = parseShortcut('F1')!;
    expect(matchesShortcut(keyEvent({ key: 'F1', code: 'F1' }), f1)).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'F1', code: 'F1', shiftKey: true }), f1)).toBe(false);
  });

  it('follows the layout letter, and the physical key once the character was replaced', () => {
    const shortcut = parseShortcut('Ctrl+Shift+A')!;
    const mods = { ctrlKey: true, shiftKey: true };
    // AZERTY: the key labelled A sits where QWERTY has Q, and is the one the system hotkey uses.
    expect(matchesShortcut(keyEvent({ key: 'A', code: 'KeyQ', ...mods }), shortcut)).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'Q', code: 'KeyA', ...mods }), shortcut)).toBe(false);
    // An input method or a Cyrillic layout reports no Latin letter at all.
    expect(matchesShortcut(keyEvent({ key: 'Process', code: 'KeyA', ...mods }), shortcut)).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'ф', code: 'KeyA', ...mods }), shortcut)).toBe(true);

    // Shift turns a digit into a symbol.
    const digit = parseShortcut('Ctrl+Shift+5')!;
    expect(matchesShortcut(keyEvent({ key: '%', code: 'Digit5', ...mods }), digit)).toBe(true);
    expect(matchesShortcut(keyEvent({ key: '^', code: 'Digit6', ...mods }), digit)).toBe(false);
  });

  it('renders the shortcut into the snapshot labels of every registered locale', async () => {
    const dictionaries = loadDefaultDictionaries();
    for (const { code } of defaultManifest.locales) {
      const i18n = await initI18nWithManifest(defaultManifest, dictionaries, code);
      for (const key of ['snapshot.trigger_tooltip', 'palette.action_snapshot']) {
        const text = i18n.t(key, { shortcut: 'Ctrl+Alt+A' });
        expect(text, `${code} ${key}`).toContain('(Ctrl+Alt+A)');
        expect(text, `${code} ${key}`).not.toContain('Ctrl+Shift+A');
      }
    }
  });
});
