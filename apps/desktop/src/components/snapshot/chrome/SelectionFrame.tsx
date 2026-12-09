import type { PointerEvent as ReactPointerEvent } from 'react';
import { HANDLE_IDS, handleAnchor, type HandleId, type PxRect } from '../model/geometry';
import { ACCENT, BORDER_WIDTH, DIM_COLOR, HANDLE } from '../tokens';

export const HANDLE_CURSORS: Record<HandleId, string> = {
  nw: 'nwse-resize',
  n: 'ns-resize',
  ne: 'nesw-resize',
  e: 'ew-resize',
  se: 'nwse-resize',
  s: 'ns-resize',
  sw: 'nesw-resize',
  w: 'ew-resize',
};

interface SelectionFrameProps {
  /** The detected window or the selection, in stage pixels. */
  rect: PxRect;
  stageWidth: number;
  stageHeight: number;
  showHandles: boolean;
  /** Given once a selection exists; until then the handles are decoration. */
  onHandlePointerDown?: (handle: HandleId, e: ReactPointerEvent<HTMLDivElement>) => void;
}

/**
 * Darkens everything around a rectangle and outlines it. The border lies outside the
 * rectangle's pixels. A handle is centered on the top-left corner of the pixel it drags, which
 * puts the left and top ones on the rectangle's edge and the right and bottom ones one pixel
 * inside it. All of it is measured in physical pixels, whatever the monitor's scaling.
 */
export function SelectionFrame({
  rect,
  stageWidth,
  stageHeight,
  showHandles,
  onHandlePointerDown,
}: SelectionFrameProps) {
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  const dimPieces: { id: string; left: number; top: number; width: number; height: number }[] = [
    { id: 'top', left: 0, top: 0, width: stageWidth, height: rect.top },
    { id: 'bottom', left: 0, top: rect.bottom, width: stageWidth, height: stageHeight - rect.bottom },
    { id: 'left', left: 0, top: rect.top, width: rect.left, height },
    { id: 'right', left: rect.right, top: rect.top, width: stageWidth - rect.right, height },
  ];

  const dotSize = HANDLE.diameter + HANDLE.ring * 2;

  return (
    <>
      {dimPieces.map(
        (piece) =>
          piece.width > 0 &&
          piece.height > 0 && (
            <div
              key={piece.id}
              data-testid={`snapshot-dim-${piece.id}`}
              className="pointer-events-none absolute"
              style={{
                left: piece.left,
                top: piece.top,
                width: piece.width,
                height: piece.height,
                backgroundColor: DIM_COLOR,
              }}
            />
          ),
      )}
      <div
        data-testid="snapshot-selection-border"
        className="pointer-events-none absolute box-border"
        style={{
          left: rect.left - BORDER_WIDTH,
          top: rect.top - BORDER_WIDTH,
          width: width + BORDER_WIDTH * 2,
          height: height + BORDER_WIDTH * 2,
          border: `${BORDER_WIDTH}px solid ${ACCENT}`,
        }}
      />
      {showHandles &&
        HANDLE_IDS.map((handle) => {
          const center = handleAnchor(rect, handle);
          return (
            <div
              key={handle}
              data-testid={`snapshot-handle-${handle}`}
              className={`absolute z-20 ${onHandlePointerDown ? '' : 'pointer-events-none'}`}
              style={{
                left: center.x - HANDLE.hitSize / 2,
                top: center.y - HANDLE.hitSize / 2,
                width: HANDLE.hitSize,
                height: HANDLE.hitSize,
                cursor: HANDLE_CURSORS[handle],
              }}
              onPointerDown={onHandlePointerDown ? (e) => onHandlePointerDown(handle, e) : undefined}
            >
              <div
                className="absolute box-border rounded-full"
                style={{
                  left: (HANDLE.hitSize - dotSize) / 2,
                  top: (HANDLE.hitSize - dotSize) / 2,
                  width: dotSize,
                  height: dotSize,
                  backgroundColor: ACCENT,
                  border: `${HANDLE.ring}px solid #FFFFFF`,
                }}
              />
            </div>
          );
        })}
    </>
  );
}
