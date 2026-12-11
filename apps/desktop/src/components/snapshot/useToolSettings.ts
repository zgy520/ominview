import { useCallback, useEffect, useRef, useState } from 'react';
import { engineClient } from '../../services/engineClient';
import {
  changeToolSettings,
  defaultToolSettings,
  sanitizeToolSettings,
  TOOL_SETTINGS_PREF_KEY,
  type SettingsChange,
  type SettingsToolId,
  type ToolSettings,
} from './model/toolSettings';

/** Changes are written this long after the last one, so that dragging a slider saves once. */
const SAVE_DELAY_MS = 400;

/** The settings as last loaded or changed; they outlive a capture while the window lives. */
let remembered: ToolSettings | null = null;

/** For tests: forget the remembered settings, as a freshly started window would. */
export function forgetToolSettings(): void {
  remembered = null;
}

/**
 * The settings of the drawing tools. They start from the stored preference, are kept in
 * memory from one capture to the next and are stored again shortly after every change.
 */
export function useToolSettings(): [
  ToolSettings,
  (tool: SettingsToolId, change: SettingsChange) => void,
] {
  const [settings, setSettings] = useState<ToolSettings>(() => remembered ?? defaultToolSettings());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const timerRef = useRef<number | null>(null);
  const changedRef = useRef(false);

  useEffect(() => {
    if (remembered) return;
    let cancelled = false;
    engineClient
      .prefsGet<unknown>(TOOL_SETTINGS_PREF_KEY)
      .then((stored) => {
        // What the user set in the meantime wins over what was stored.
        if (cancelled || changedRef.current) return;
        remembered = sanitizeToolSettings(stored);
        setSettings(remembered);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    void engineClient.prefsSet(TOOL_SETTINGS_PREF_KEY, settingsRef.current).catch(() => {});
  }, []);

  // A change still waiting to be stored is stored when the capture ends.
  useEffect(
    () => () => {
      if (timerRef.current !== null) save();
    },
    [save],
  );

  const change = useCallback(
    (tool: SettingsToolId, delta: SettingsChange) => {
      const next = changeToolSettings(settingsRef.current, tool, delta);
      settingsRef.current = next;
      remembered = next;
      changedRef.current = true;
      setSettings(next);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(save, SAVE_DELAY_MS);
    },
    [save],
  );

  return [settings, change];
}
