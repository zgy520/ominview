/** Default snapshot shortcut; the desktop shell holds the same value as its hotkey default. */
export const DEFAULT_SNAPSHOT_SHORTCUT = 'Alt+Shift+S';

export interface ParsedShortcut {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  /** The trigger as `KeyboardEvent.key` reports it: `S`, `5`, `F1`, `PrintScreen`. */
  key: string;
  /** The trigger as `KeyboardEvent.code` reports it: `KeyS`, `Digit5`, `F1`, `PrintScreen`. */
  code: string;
}

type ShortcutKeyEvent = Pick<
  KeyboardEvent,
  'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'key' | 'code'
>;

/**
 * Parses a shortcut in the form the desktop shell reports it, such as `Alt+Shift+S`, `Ctrl+Alt+A`
 * or `F1`. Returns `null` for a disabled (`off`, empty) or unrecognized shortcut.
 */
export function parseShortcut(raw: string): ParsedShortcut | null {
  const parsed: ParsedShortcut = {
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    key: '',
    code: '',
  };
  for (const part of raw.split('+')) {
    const token = part.trim().toLowerCase();
    if (token === 'ctrl') parsed.ctrl = true;
    else if (token === 'alt') parsed.alt = true;
    else if (token === 'shift') parsed.shift = true;
    else if (token === 'win') parsed.meta = true;
    else if (parsed.key !== '') return null;
    else if (/^[a-z]$/.test(token)) {
      parsed.key = token.toUpperCase();
      parsed.code = `Key${parsed.key}`;
    } else if (/^[0-9]$/.test(token)) {
      parsed.key = token;
      parsed.code = `Digit${token}`;
    } else if (/^f([1-9]|1[0-2])$/.test(token)) {
      parsed.key = token.toUpperCase();
      parsed.code = parsed.key;
    } else if (token === 'printscreen') {
      parsed.key = 'PrintScreen';
      parsed.code = 'PrintScreen';
    } else {
      return null;
    }
  }
  return parsed.key === '' ? null : parsed;
}

/** Whether a key event is exactly this shortcut: same trigger key, same modifiers, no extras. */
export function matchesShortcut(event: ShortcutKeyEvent, shortcut: ParsedShortcut): boolean {
  if (
    event.ctrlKey !== shortcut.ctrl ||
    event.altKey !== shortcut.alt ||
    event.shiftKey !== shortcut.shift ||
    event.metaKey !== shortcut.meta
  ) {
    return false;
  }
  const { key } = event;
  // A plain letter or digit names the key in the active layout, as the system-wide hotkey does.
  if (/^[a-z0-9]$/i.test(key)) return key.toUpperCase() === shortcut.key;
  if (key === shortcut.key) return true;
  // Shift, an input method or a non-Latin layout replaced the character (`%`, `Process`, `ы`):
  // fall back to the physical key.
  return event.code === shortcut.code;
}
