import type { CSSProperties, ReactNode } from 'react';

interface StageWidgetProps {
  /** Top-left corner in stage pixels. */
  left: number;
  top: number;
  /** Scaling of the monitor the widget sits on; its content is laid out in logical pixels. */
  scale: number;
  testId?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

/**
 * Places a widget on the stage. The stage counts physical pixels, a widget is designed for a
 * 100 % monitor: scaling it by the monitor's factor gives it the same apparent size everywhere.
 */
export function StageWidget({
  left,
  top,
  scale,
  testId,
  className,
  style,
  children,
}: StageWidgetProps) {
  return (
    <div
      data-testid={testId}
      data-scale={scale}
      className={className}
      style={{
        position: 'absolute',
        left,
        top,
        transform: `scale(${scale})`,
        transformOrigin: '0 0',
        ...style,
      }}
    >
      {children}
    </div>
  );
}
