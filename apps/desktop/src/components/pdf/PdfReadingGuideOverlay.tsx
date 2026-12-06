import type { CSSProperties, RefObject } from 'react';

export interface PdfReadingGuideOverlayProps {
  overlayRef?: RefObject<HTMLDivElement | null>;
  initialY?: number;
  bandHeightPx: number;
  isDarkSurface: boolean;
}

/**
 * Pure `pointer-events-none` translucent focus band driven by CSS custom property `--ov-guide-y`
 * so pointer motion updates at display refresh rate with zero React re-renders.
 */
export function PdfReadingGuideOverlay({
  overlayRef,
  initialY = 220,
  bandHeightPx,
  isDarkSurface,
}: PdfReadingGuideOverlayProps) {
  const half = Math.round(bandHeightPx / 2);
  const shadeClass = isDarkSurface ? 'bg-black/35' : 'bg-slate-900/18';
  const borderColor = isDarkSurface ? 'border-sky-400/35' : 'border-sky-600/30';
  const rootStyle = {
    '--ov-guide-y': `${Math.round(initialY)}px`,
  } as CSSProperties;

  return (
    <div
      ref={overlayRef}
      data-testid="pdf-reading-guide-overlay"
      data-center-y={Math.round(initialY)}
      data-band-height={bandHeightPx}
      aria-hidden="true"
      style={rootStyle}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      {/* Upper dimmed curtain */}
      <div
        style={{ height: `max(0px, calc(var(--ov-guide-y, ${initialY}px) - ${half}px))` }}
        className={`absolute inset-x-0 top-0 ${shadeClass}`}
      />
      {/* Crisp focus rail borders around active reading line band */}
      <div
        style={{
          top: `max(0px, calc(var(--ov-guide-y, ${initialY}px) - ${half}px))`,
          height: `${bandHeightPx}px`,
        }}
        className={`absolute inset-x-0 border-y ${borderColor}`}
      />
      {/* Lower dimmed curtain */}
      <div
        style={{ top: `max(0px, calc(var(--ov-guide-y, ${initialY}px) + ${half}px))` }}
        className={`absolute inset-x-0 bottom-0 ${shadeClass}`}
      />
    </div>
  );
}
