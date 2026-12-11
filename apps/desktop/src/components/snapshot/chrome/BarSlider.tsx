import { useEffect, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ACCENT, BAR } from '../tokens';

interface BarSliderProps {
  /** Left edge of the control, in logical pixels from the bar's corner. */
  x: number;
  testId: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  /** What a screen reader says for the value; the number itself by default. */
  valueText?: string;
  /**
   * A color: a small and a large dot in it stand left and right of the track, as on a slider
   * for the width of a line. Without one the track begins at `x`.
   */
  dots?: string;
  /** `commit` is false while the thumb is being dragged and true once the value stands. */
  onChange: (value: number, commit: boolean) => void;
}

const TRACK_WIDTH = 58;
const TRACK_HEIGHT = 4;
const THUMB_WIDTH = 8;
const THUMB_HEIGHT = 18;
/** The thumb reaches two pixels beyond the track at either end. */
const THUMB_OVERHANG = 2;
/** With dots: the small one, the track 20 further right, the large one behind it. */
const SMALL_DOT = 6;
const LARGE_DOT = 12;
const TRACK_OFFSET_WITH_DOTS = 20;
const LARGE_DOT_OFFSET = 90;
/** The track can be grabbed this far around it. */
const GRAB_MARGIN = 6;

/** How far the thumb's left edge travels from the smallest to the largest value. */
const TRAVEL = TRACK_WIDTH + THUMB_OVERHANG * 2 - THUMB_WIDTH;

function dotStyle(size: number, left: number, color: string) {
  return {
    left,
    top: (BAR.height - size) / 2,
    width: size,
    height: size,
    backgroundColor: color,
    // White would vanish on the white bar.
    boxShadow: color.toUpperCase() === '#FFFFFF' ? `inset 0 0 0 1px ${BAR.muted}` : undefined,
  };
}

/** A short slider of a settings bar: a track with a blue thumb, filled up to the thumb. */
export function BarSlider({
  x,
  testId,
  label,
  min,
  max,
  step,
  value,
  valueText,
  dots,
  onChange,
}: BarSliderProps) {
  const zoneRef = useRef<HTMLDivElement | null>(null);
  const stopDragRef = useRef<(() => void) | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => () => stopDragRef.current?.(), []);

  const steps = Math.round((max - min) / step);
  const snap = (raw: number) => {
    const index = Math.max(0, Math.min(steps, Math.round((raw - min) / step)));
    // Rounded so that steps like 0.05 do not pile up binary fractions.
    return Math.round((min + index * step) * 1000) / 1000;
  };
  const current = snap(value);
  const trackLeft = dots ? TRACK_OFFSET_WITH_DOTS : 0;

  const valueAt = (clientX: number): number | null => {
    const rect = zoneRef.current?.getBoundingClientRect();
    if (!rect || !(rect.width > 0)) return null;
    const zoom = rect.width / (TRACK_WIDTH + GRAB_MARGIN * 2);
    const onTrack = (clientX - rect.left) / zoom - GRAB_MARGIN;
    const ratio = Math.max(
      0,
      Math.min(1, (onTrack + THUMB_OVERHANG - THUMB_WIDTH / 2) / TRAVEL),
    );
    return snap(min + ratio * (max - min));
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Keeps the keyboard focus where it is, such as in a text being written.
    e.preventDefault();
    const first = valueAt(e.clientX);
    if (first === null) return;
    let latest = first;
    onChangeRef.current(first, false);

    const onMove = (move: PointerEvent) => {
      const next = valueAt(move.clientX);
      if (next === null || next === latest) return;
      latest = next;
      onChangeRef.current(next, false);
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      stopDragRef.current = null;
    };
    const onUp = () => {
      stop();
      onChangeRef.current(latest, true);
    };
    stopDragRef.current?.();
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    stopDragRef.current = stop;
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next =
      e.key === 'ArrowLeft' || e.key === 'ArrowDown'
        ? current - step
        : e.key === 'ArrowRight' || e.key === 'ArrowUp'
          ? current + step
          : e.key === 'Home'
            ? min
            : e.key === 'End'
              ? max
              : null;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (snap(next) !== current) onChange(snap(next), true);
  };

  const thumbLeft = trackLeft - THUMB_OVERHANG + ((current - min) / (max - min)) * TRAVEL;

  return (
    <div className="absolute top-0" style={{ left: x, height: BAR.height }}>
      {dots && (
        <span aria-hidden="true" className="absolute rounded-full" style={dotStyle(SMALL_DOT, 0, dots)} />
      )}
      <div
        ref={zoneRef}
        role="slider"
        tabIndex={0}
        data-testid={testId}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={current}
        aria-valuetext={valueText}
        className="absolute cursor-pointer outline-none"
        style={{
          left: trackLeft - GRAB_MARGIN,
          top: 4,
          width: TRACK_WIDTH + GRAB_MARGIN * 2,
          height: BAR.height - 8,
        }}
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute"
        style={{
          left: trackLeft,
          top: (BAR.height - TRACK_HEIGHT) / 2,
          width: TRACK_WIDTH,
          height: TRACK_HEIGHT,
          borderRadius: TRACK_HEIGHT / 2,
          backgroundColor: BAR.muted,
        }}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute"
        style={{
          left: trackLeft,
          top: (BAR.height - TRACK_HEIGHT) / 2,
          width: thumbLeft - trackLeft + THUMB_WIDTH / 2,
          height: TRACK_HEIGHT,
          borderRadius: TRACK_HEIGHT / 2,
          backgroundColor: ACCENT,
        }}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute"
        style={{
          left: thumbLeft,
          top: (BAR.height - THUMB_HEIGHT) / 2,
          width: THUMB_WIDTH,
          height: THUMB_HEIGHT,
          borderRadius: 4,
          backgroundColor: ACCENT,
        }}
      />
      {dots && (
        <span
          aria-hidden="true"
          className="absolute rounded-full"
          style={dotStyle(LARGE_DOT, LARGE_DOT_OFFSET, dots)}
        />
      )}
    </div>
  );
}
