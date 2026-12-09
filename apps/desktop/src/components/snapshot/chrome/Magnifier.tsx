import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { formatColor, isDarkPixel, pixelAt, type ColorFormat, type Rgb } from '../model/color';
import type { SnapshotFrame, StageMonitor } from '../model/frame';
import type { PxPoint } from '../model/geometry';
import { placeMagnifier } from '../model/placement';
import { ACCENT, MAGNIFIER } from '../tokens';
import { StageWidget } from './StageWidget';

interface MagnifierProps {
  frame: SnapshotFrame;
  /** The pixel under the pointer, in stage pixels. */
  point: PxPoint;
  /** The monitor the pointer is on. */
  monitor: StageMonitor;
  format: ColorFormat;
  /** A color value that was just copied; replaces the copy hint while set. */
  copied: string | null;
}

const BLACK: Rgb = [0, 0, 0];

/**
 * Enlarges the pixels around the pointer and names the one under it: its position on the
 * desktop and its color. Follows the pointer while aiming and dragging.
 */
export function Magnifier({ frame, point, monitor, format, copied }: MagnifierProps) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const box = placeMagnifier(point, monitor);
  const color = pixelAt(frame, point) ?? BLACK;
  const colorText = formatColor(color, format);
  const source = MAGNIFIER.sourcePixels;

  useLayoutEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    // Pixels beyond the frame stay transparent and show the black backing.
    const image = ctx.createImageData(source, source);
    const x0 = point.x - source / 2;
    const y0 = point.y - source / 2;
    const fromX = Math.max(0, x0);
    const toX = Math.min(frame.width, x0 + source);
    for (let row = 0; row < source && toX > fromX; row += 1) {
      const y = y0 + row;
      if (y < 0 || y >= frame.height) continue;
      const rowStart = y * frame.width;
      image.data.set(
        frame.rgba.subarray((rowStart + fromX) * 4, (rowStart + toX) * 4),
        (row * source + (fromX - x0)) * 4,
      );
    }
    ctx.putImageData(image, 0, 0);
  }, [frame, point.x, point.y, source]);

  const crosshairStart = (MAGNIFIER.zoomSize - MAGNIFIER.crosshair) / 2;
  const rowClass = 'overflow-hidden text-ellipsis whitespace-nowrap';

  return (
    <StageWidget
      left={box.left}
      top={box.top}
      scale={monitor.scale}
      testId="snapshot-magnifier"
      className="pointer-events-none z-40"
      style={{ width: MAGNIFIER.width, height: MAGNIFIER.height }}
    >
      <div
        className="relative overflow-hidden bg-black"
        style={{ width: MAGNIFIER.zoomSize, height: MAGNIFIER.zoomSize }}
      >
        <canvas
          ref={canvasRef}
          width={source}
          height={source}
          className="block"
          style={{
            width: MAGNIFIER.zoomSize,
            height: MAGNIFIER.zoomSize,
            imageRendering: 'pixelated',
          }}
        />
        <div
          className="absolute"
          style={{
            left: 0,
            top: crosshairStart,
            width: MAGNIFIER.zoomSize,
            height: MAGNIFIER.crosshair,
            backgroundColor: ACCENT,
          }}
        />
        <div
          className="absolute"
          style={{
            left: crosshairStart,
            top: 0,
            width: MAGNIFIER.crosshair,
            height: MAGNIFIER.zoomSize,
            backgroundColor: ACCENT,
          }}
        />
        <div
          data-testid="snapshot-magnifier-frame"
          data-tone={isDarkPixel(color) ? 'dark' : 'light'}
          className="absolute inset-0"
          style={{
            boxShadow: `inset 0 0 0 1px ${
              isDarkPixel(color) ? MAGNIFIER.borderOnDark : MAGNIFIER.borderOnLight
            }`,
          }}
        />
      </div>
      <div
        className="box-border text-white"
        style={{
          height: MAGNIFIER.infoHeight,
          paddingTop: MAGNIFIER.paddingTop,
          paddingInline: MAGNIFIER.paddingLeft,
          backgroundColor: MAGNIFIER.infoBackground,
          fontSize: MAGNIFIER.fontSize,
          lineHeight: `${MAGNIFIER.lineHeight}px`,
        }}
      >
        <div data-testid="snapshot-magnifier-position" className={rowClass}>
          {t('snapshot.magnifier_position', {
            x: String(frame.origin.x + point.x),
            y: String(frame.origin.y + point.y),
          })}
        </div>
        <div className="flex min-w-0 items-start" style={{ gap: 4 }}>
          <span
            data-testid="snapshot-magnifier-swatch"
            className="box-border block shrink-0"
            style={{
              width: MAGNIFIER.swatchSize,
              height: MAGNIFIER.swatchSize,
              marginTop: MAGNIFIER.swatchDrop,
              border: '1px solid #FFFFFF',
              backgroundColor: `rgb(${color[0]}, ${color[1]}, ${color[2]})`,
            }}
          />
          <span data-testid="snapshot-magnifier-color" className={`min-w-0 ${rowClass}`}>
            {colorText}
          </span>
        </div>
        <div data-testid="snapshot-magnifier-copy" className={rowClass}>
          {copied
            ? t('snapshot.magnifier_copied', { value: copied })
            : t('snapshot.magnifier_copy_hint')}
        </div>
        <div className={rowClass}>{t('snapshot.magnifier_format_hint')}</div>
      </div>
    </StageWidget>
  );
}
