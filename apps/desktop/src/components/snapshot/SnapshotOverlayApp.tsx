import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { applyLocaleToDocument, defaultManifest } from '../../i18n';
import { engineClient } from '../../services/engineClient';
import { buildSnapshotFrame, type SnapshotFrame } from './model/frame';
import { SnapshotStudio } from './SnapshotStudio';

/**
 * Root of the dedicated `snapshot-overlay` window, which the shell stretches over the frozen
 * part of the desktop. Fetches the frame as raw bytes, runs the capture UI on it and hides the
 * window again without bringing the main window to the front.
 */
export function SnapshotOverlayApp() {
  const { i18n } = useTranslation('common');
  const [frame, setFrame] = useState<SnapshotFrame | null>(null);

  const syncShellPrefs = useCallback(async () => {
    try {
      const [savedLocale, savedTheme] = await Promise.all([
        engineClient.prefsGet('locale'),
        engineClient.prefsGet('theme'),
      ]);
      if (typeof savedLocale === 'string' && savedLocale !== i18n.language) {
        await i18n.changeLanguage(savedLocale);
        applyLocaleToDocument(defaultManifest, savedLocale);
      }
      if (typeof savedTheme === 'string' && typeof document !== 'undefined') {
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
      const payload = await engineClient.takePendingScreenSnapshot();
      if (payload) {
        setFrame(buildSnapshotFrame(payload, window.devicePixelRatio));
      }
    } catch {
      setFrame(null);
      await engineClient.closeSnapshotOverlay();
    }
  }, [syncShellPrefs]);

  const dismissOverlay = useCallback(() => {
    setFrame(null);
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
    if (frame) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissOverlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [frame, dismissOverlay]);

  const handleFramePainted = useCallback(() => {
    void engineClient.showSnapshotOverlay();
  }, []);

  return (
    <div
      data-testid="system-snapshot-overlay-root"
      className="fixed inset-0 h-screen w-screen overflow-hidden bg-transparent select-none"
    >
      <SnapshotStudio
        frame={frame}
        onFramePainted={handleFramePainted}
        onClose={dismissOverlay}
        onCopied={() => {}}
        onSaved={() => {}}
        onError={dismissOverlay}
      />
    </div>
  );
}
