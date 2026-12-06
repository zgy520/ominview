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

export function decodeRgbaBinaryPayload(
  raw: ArrayBuffer | number[],
): { width: number; height: number; rgba: Uint8ClampedArray } | null {
  const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw);
  if (bytes.byteLength < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const expected = width * height * 4;
  if (width === 0 || height === 0 || bytes.byteLength < 8 + expected) return null;
  return {
    width,
    height,
    rgba: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + 8, expected),
  };
}
