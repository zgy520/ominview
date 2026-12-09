let globalRequestSeq = 100;

/** Monotonic cross-tab request ID generator preventing cancellation ID collisions between tabs. */
export function nextEngineRequestId(): number {
  globalRequestSeq += 1;
  return globalRequestSeq;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isWindowsWebViewOrigin(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.location.hostname === 'tauri.localhost' ||
      window.location.protocol === 'http:' ||
      navigator.userAgent.includes('Windows'))
  );
}
