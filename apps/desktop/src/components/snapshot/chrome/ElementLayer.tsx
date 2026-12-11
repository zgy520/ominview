import { useId } from 'react';
import { elementBounds, elementHandles, type SnapshotElement } from '../model/elements';
import type { PxRect } from '../model/geometry';
import { dimLayer } from '../render/dim';
import { boxPath, elementPaints, ellipsePath, toSvgPath } from '../render/paths';
import {
  TEXT_BOX_PADDING,
  TEXT_FONT_FAMILY,
  textGeometry,
  textInkColor,
  textLines,
} from '../render/text';
import { watermarkLayout } from '../render/watermark';
import { ACCENT, ELEMENT_HANDLE } from '../tokens';

interface ElementLayerProps {
  /** Size of the stage: the layer is drawn in image pixels. */
  width: number;
  height: number;
  /** The selection; nothing drawn shows outside it. */
  clip: PxRect;
  /** Back to front, the element being drawn included. */
  elements: readonly SnapshotElement[];
  selectedId: string | null;
  /** An element left out: a text is shown by its editing box while it is rewritten. */
  hiddenId: string | null;
}

/** Nothing inherited from the page may shape the glyphs: the export draws them with the plain font. */
const PLAIN_TEXT = { whiteSpace: 'pre', fontFeatureSettings: 'normal', letterSpacing: 'normal' } as const;

function colorOf(el: SnapshotElement): string {
  return 'color' in el ? el.color : ACCENT;
}

/**
 * What is drawn on top of the capture: the dark layer of the highlights, the elements, the
 * watermark over them, and the handles of the selected element. Shapes come from the same
 * paths the export draws; pixelated regions are part of the picture below.
 */
export function ElementLayer({
  width,
  height,
  clip,
  elements,
  selectedId,
  hiddenId,
}: ElementLayerProps) {
  const id = useId();
  const clipId = `${id}clip`;
  const maskId = `${id}mask`;
  const selected = selectedId ? elements.find((el) => el.id === selectedId) : undefined;
  const selectedBox = selected ? elementBounds(selected) : null;
  // A smeared line is outlined around what it pixelates, not along its middle.
  const outlineReach = selected?.kind === 'mosaic' && selected.stroke ? selected.stroke.width / 2 : 0;
  const dim = dimLayer(elements);
  const clipBox = {
    x: clip.left,
    y: clip.top,
    width: clip.right - clip.left,
    height: clip.bottom - clip.top,
  };

  return (
    <svg
      data-testid="snapshot-elements"
      className="pointer-events-none absolute left-0 top-0 block"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
    >
      <defs>
        <clipPath id={clipId}>
          <rect {...clipBox} />
        </clipPath>
        {dim && (
          <mask id={maskId} maskUnits="userSpaceOnUse" {...clipBox}>
            <rect {...clipBox} fill="#FFFFFF" />
            {dim.holes.map((hole, idx) => (
              <path
                key={idx}
                d={toSvgPath(hole.shape === 'ellipse' ? ellipsePath(hole.box) : boxPath(hole.box))}
                fill="#000000"
              />
            ))}
          </mask>
        )}
      </defs>
      <g clipPath={`url(#${clipId})`}>
        {dim && (
          <rect
            data-testid="snapshot-dim-layer"
            {...clipBox}
            fill="#000000"
            fillOpacity={dim.dim}
            mask={`url(#${maskId})`}
          />
        )}

        {elements.map((el) => {
          if (
            el.id === hiddenId ||
            el.kind === 'mosaic' ||
            el.kind === 'highlight' ||
            el.kind === 'watermark'
          ) {
            return null;
          }
          const geometry = el.kind === 'text' ? textGeometry(el.fontPt) : null;
          return (
            <g key={el.id} data-testid={`snapshot-element-${el.kind}`} data-id={el.id}>
              {elementPaints(el).map((paint, idx) => (
                <path
                  key={idx}
                  d={toSvgPath(paint.path)}
                  fill={paint.fill ?? 'none'}
                  stroke={paint.stroke?.color ?? 'none'}
                  strokeWidth={paint.stroke?.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
              {el.kind === 'text' &&
                geometry &&
                textLines(el.text).map((line, idx) => (
                  <text
                    key={idx}
                    x={el.x + TEXT_BOX_PADDING}
                    y={el.y + geometry.baseline + idx * geometry.lineHeight}
                    fill={textInkColor(el.color, el.fill)}
                    fontFamily={TEXT_FONT_FAMILY}
                    fontSize={geometry.fontPx}
                    fontWeight={400}
                    style={PLAIN_TEXT}
                  >
                    {line}
                  </text>
                ))}
            </g>
          );
        })}

        {/* The watermark is stamped over everything drawn. */}
        {elements.map((el) => {
          if (el.kind !== 'watermark') return null;
          const layout = watermarkLayout(el, clip);
          const degrees = (-layout.angle * 180) / Math.PI;
          return (
            <g
              key={el.id}
              data-testid="snapshot-element-watermark"
              opacity={layout.opacity}
              fill={layout.color}
              fontFamily={TEXT_FONT_FAMILY}
              fontSize={layout.fontPx}
              fontWeight={layout.fontWeight}
              style={PLAIN_TEXT}
            >
              {layout.centers.map((center) => (
                <text
                  key={`${center.x},${center.y}`}
                  transform={`translate(${center.x} ${center.y}) rotate(${degrees})`}
                  x={layout.startX}
                  y={layout.baselineY}
                >
                  {layout.text}
                </text>
              ))}
            </g>
          );
        })}
      </g>

      {selected && selectedBox && selected.id !== hiddenId && (
        <g data-testid="snapshot-element-selection" data-id={selected.id}>
          {/* What has no line of its own is outlined while it is selected. */}
          {(selected.kind === 'text' ||
            selected.kind === 'mosaic' ||
            selected.kind === 'highlight') && (
            <path
              d={toSvgPath(
                selected.kind === 'highlight' && selected.shape === 'ellipse'
                  ? ellipsePath(selectedBox)
                  : boxPath({
                      x: selectedBox.x - outlineReach + 0.5,
                      y: selectedBox.y - outlineReach + 0.5,
                      w: Math.max(0, selectedBox.w + outlineReach * 2 - 1),
                      h: Math.max(0, selectedBox.h + outlineReach * 2 - 1),
                    }),
              )}
              fill="none"
              stroke={colorOf(selected)}
              strokeWidth={1}
              strokeDasharray={selected.kind === 'text' ? undefined : '4 3'}
            />
          )}
          {elementHandles(selected).map((handle) => (
            <circle
              key={handle.id}
              data-testid={`snapshot-element-handle-${handle.id}`}
              cx={handle.x}
              cy={handle.y}
              r={(ELEMENT_HANDLE.diameter - 1) / 2}
              fill="#FFFFFF"
              stroke={colorOf(selected)}
              strokeWidth={1}
            />
          ))}
        </g>
      )}
    </svg>
  );
}
