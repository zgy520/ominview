import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SnapshotStudioOverlay } from './SnapshotStudioOverlay';
import type { SnapshotCapture } from './snapshotCanvas';
import { applyLocaleToDocument, defaultManifest } from '../i18n';
import { engineClient } from '../services/engineClient';

/**
 * Minimal standalone React root mounted inside the dedicated borderless topmost
 * `snapshot-overlay` Tauri window. Pulls the frozen desktop RGBA frame over raw
 * binary IPC, lets the user crop/annotate/copy/save, and immediately hides the
 * overlay without pulling the OmniView main window to the foreground.
 */
export function SnapshotOverlayApp() {
  const { i18n } = useTranslation('common');
  const [capture, setCapture] = useState<SnapshotCapture | null>(null);

  const syncShellPrefs = useCallback(async () => {
    try {
      const [savedLocale, savedTheme] = await Promise.all([
        engineClient.prefsGet<string>('locale'),
        engineClient.prefsGet<string>('theme'),
      ]);
      if (savedLocale && savedLocale !== i18n.language) {
        await i18n.changeLanguage(savedLocale);
        applyLocaleToDocument(defaultManifest, savedLocale);
      }
      if (savedTheme && typeof document !== 'undefined') {
        if (savedTheme === 'light') {
          document.documentElement.removeAttribute('data-theme');
        } else {
          document.documentElement.setAttribute('data-theme', savedTheme);
        }
      }
    } catch {
      // Ignore preference read errors in overlay
    }
  }, [i18n]);

  const loadPendingFrame = useCallback(async () => {
    void syncShellPrefs();
    try {
      const frame = await engineClient.takePendingScreenSnapshot();
      if (frame) {
        setCapture(frame);
      }
    } catch {
      setCapture(null);
      await engineClient.closeSnapshotOverlay();
    }
  }, [syncShellPrefs]);

  const dismissOverlay = useCallback(() => {
    setCapture(null);
    void engineClient.closeSnapshotOverlay();
  }, []);

  useEffect(() => {
    void loadPendingFrame();
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void engineClient.onScreenSnapshotReady(() => {
      if (!cancelled) {
        void loadPendingFrame();
      }
    }).then((fn) => {
      if (cancelled) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [loadPendingFrame]);

  // Fallback Esc guard while the frozen frame is still transferring
  useEffect(() => {
    if (capture) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissOverlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [capture, dismissOverlay]);

  const handleFramePainted = useCallback(() => {
    void engineClient.showSnapshotOverlay();
  }, []);

  return (
    <div
      data-testid="system-snapshot-overlay-root"
      className="fixed inset-0 h-screen w-screen overflow-hidden bg-transparent select-none"
    >
      <SnapshotStudioOverlay
        capture={capture}
        onFramePainted={handleFramePainted}
        onClose={dismissOverlay}
        onCopied={dismissOverlay}
        onSaved={dismissOverlay}
        onError={dismissOverlay}
      />
    </div>
  );
}
