import type { CSSProperties, ReactNode } from 'react';
import { BAR } from '../tokens';

interface BarSurfaceProps {
  /** Logical width of the bar's box. */
  width: number;
  role?: string;
  label?: string;
  children: ReactNode;
}

/**
 * The white rounded surface of a floating bar. Children are placed in logical pixels from the
 * top-left corner of the bar's box; the visible surface is one pixel smaller on every side.
 */
export function BarSurface({ width, role, label, children }: BarSurfaceProps) {
  const surface: CSSProperties = {
    position: 'absolute',
    inset: BAR.inset,
    borderRadius: BAR.radius,
    backgroundColor: BAR.background,
    boxShadow: BAR.shadow,
  };
  return (
    <div
      role={role}
      aria-label={label}
      className="relative box-border select-none"
      style={{ width, height: BAR.height, color: BAR.ink }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div aria-hidden="true" style={surface} />
      {children}
    </div>
  );
}

/** A thin vertical line between two groups of controls, centered on `center`. */
export function BarSeparator({ center, height }: { center: number; height: number }) {
  return (
    <div
      aria-hidden="true"
      className="absolute"
      style={{
        left: center - 1,
        top: (BAR.height - height) / 2,
        width: 2,
        height,
        backgroundColor: BAR.muted,
      }}
    />
  );
}
