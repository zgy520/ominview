import { RECT_CORNER_RADIUS } from '../tokens';
import type { ArrowElement, Box, SnapshotElement } from '../model/elements';
import { TEXT_FILL_RADIUS } from './text';

/**
 * Turns annotations into shapes. The same shapes are drawn on screen (as SVG paths) and into
 * the exported picture (on a canvas), which is what keeps the two identical.
 */

export type PathCommand =
  | ['M', number, number]
  | ['L', number, number]
  | ['C', number, number, number, number, number, number]
  | ['Z'];

/** A line; its ends and corners are always round. */
export interface StrokeStyle {
  color: string;
  width: number;
}

/** One filled and / or stroked path. */
export interface Paint {
  path: PathCommand[];
  fill?: string;
  stroke?: StrokeStyle;
}

/** Control point distance that makes a cubic curve follow a quarter circle of radius 1. */
const KAPPA = 0.5522847498;

/** A box; with a radius its corners are rounded, as far as its size allows. */
export function boxPath(box: Box, radius = 0): PathCommand[] {
  const { x, y, w, h } = box;
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r === 0) {
    return [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];
  }
  const k = r * (1 - KAPPA);
  const right = x + w;
  const bottom = y + h;
  return [
    ['M', x + r, y],
    ['L', right - r, y],
    ['C', right - k, y, right, y + k, right, y + r],
    ['L', right, bottom - r],
    ['C', right, bottom - k, right - k, bottom, right - r, bottom],
    ['L', x + r, bottom],
    ['C', x + k, bottom, x, bottom - k, x, bottom - r],
    ['L', x, y + r],
    ['C', x, y + k, x + k, y, x + r, y],
    ['Z'],
  ];
}

/** The ellipse inscribed in a box. */
export function ellipsePath(box: Box): PathCommand[] {
  const rx = box.w / 2;
  const ry = box.h / 2;
  const cx = box.x + rx;
  const cy = box.y + ry;
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    ['M', cx + rx, cy],
    ['C', cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry],
    ['C', cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy],
    ['C', cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry],
    ['C', cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy],
    ['Z'],
  ];
}

/** Size of an arrow head for a line of the given width: length, half width, and neck depth. */
export function arrowHeadSize(width: number): { length: number; half: number; neck: number } {
  const length = Math.max(4 * width, 10);
  return { length, half: length / 2, neck: (length * 5) / 6 };
}

/** Size of the head of the bold arrow, whose shaft widens from the tail to the head. */
export function boldArrowSize(width: number): {
  length: number;
  half: number;
  neck: number;
  neckHalf: number;
  tailHalf: number;
} {
  const length = Math.max(5 * width, 14);
  return {
    length,
    half: length * 0.55,
    neck: length * 0.8,
    neckHalf: Math.max(width * 0.9, 2),
    tailHalf: Math.max(width / 6, 0.5),
  };
}

function wavePath(
  from: { x: number; y: number },
  ux: number,
  uy: number,
  length: number,
  width: number,
): PathCommand[] {
  // Whole half waves, so the line ends on its axis; each one bulges to the other side.
  const halfWave = Math.max(8, width * 3);
  const count = Math.max(1, Math.round(length / halfWave));
  const step = length / count;
  const amplitude = Math.max(3, width * 1.25);
  const path: PathCommand[] = [['M', from.x, from.y]];
  for (let i = 0; i < count; i += 1) {
    const side = i % 2 === 0 ? 1 : -1;
    const start = i * step;
    const point = (along: number, across: number): [number, number] => [
      from.x + ux * along - uy * across,
      from.y + uy * along + ux * across,
    ];
    const [c1x, c1y] = point(start + step / 3, side * amplitude * 1.33);
    const [c2x, c2y] = point(start + (step * 2) / 3, side * amplitude * 1.33);
    const [ex, ey] = point(start + step, 0);
    path.push(['C', c1x, c1y, c2x, c2y, ex, ey]);
  }
  return path;
}

function arrowPaints(el: ArrowElement): Paint[] {
  const tail = { x: el.x1, y: el.y1 };
  const tip = { x: el.x2, y: el.y2 };
  const dx = tip.x - tail.x;
  const dy = tip.y - tail.y;
  const length = Math.hypot(dx, dy);
  const stroke: StrokeStyle = { color: el.color, width: el.width };
  if (length === 0) {
    return [{ path: [['M', tail.x, tail.y], ['L', tip.x, tip.y]], stroke }];
  }
  const ux = dx / length;
  const uy = dy / length;
  /** A point `back` behind the tip and `side` to the left of the line. */
  const behindTip = (back: number, side: number): [number, number] => [
    tip.x - ux * back - uy * side,
    tip.y - uy * back + ux * side,
  ];

  if (el.style === 'line') {
    return [{ path: [['M', tail.x, tail.y], ['L', tip.x, tip.y]], stroke }];
  }
  if (el.style === 'wave') {
    return [{ path: wavePath(tail, ux, uy, length, el.width), stroke }];
  }
  if (el.style === 'bold') {
    const size = boldArrowSize(el.width);
    const head = Math.min(size.length, length);
    const scale = head / size.length;
    const [blx, bly] = behindTip(head, size.half * scale);
    const [brx, bry] = behindTip(head, -size.half * scale);
    const [nlx, nly] = behindTip(size.neck * scale, size.neckHalf * scale);
    const [nrx, nry] = behindTip(size.neck * scale, -size.neckHalf * scale);
    const tlx = tail.x - uy * size.tailHalf;
    const tly = tail.y + ux * size.tailHalf;
    const trx = tail.x + uy * size.tailHalf;
    const tryy = tail.y - ux * size.tailHalf;
    return [
      {
        path: [
          ['M', tip.x, tip.y],
          ['L', blx, bly],
          ['L', nlx, nly],
          ['L', tlx, tly],
          ['L', trx, tryy],
          ['L', nrx, nry],
          ['L', brx, bry],
          ['Z'],
        ],
        fill: el.color,
      },
    ];
  }

  // The default: a line with a solid head whose barbs sweep back.
  const size = arrowHeadSize(el.width);
  const head = Math.min(size.length, length);
  const scale = head / size.length;
  const neck = size.neck * scale;
  const [blx, bly] = behindTip(head, size.half * scale);
  const [brx, bry] = behindTip(head, -size.half * scale);
  const [nlx, nly] = behindTip(neck, (el.width / 2) * scale);
  const [nrx, nry] = behindTip(neck, (-el.width / 2) * scale);
  const [sx, sy] = behindTip(neck, 0);
  return [
    { path: [['M', tail.x, tail.y], ['L', sx, sy]], stroke },
    {
      path: [
        ['M', tip.x, tip.y],
        ['L', blx, bly],
        ['L', nlx, nly],
        ['L', nrx, nry],
        ['L', brx, bry],
        ['Z'],
      ],
      fill: el.color,
    },
  ];
}

/**
 * The shapes of an element, back to front. For a text that is the block behind it, when it
 * has one; its letters are laid out as text. Pixelation, highlights and the watermark have no
 * shape of their own: they change the picture as a whole.
 */
export function elementPaints(el: SnapshotElement): Paint[] {
  switch (el.kind) {
    case 'rect':
      return [
        {
          path: boxPath(el, RECT_CORNER_RADIUS),
          stroke: { color: el.color, width: el.width },
        },
      ];
    case 'ellipse':
      return [{ path: ellipsePath(el), stroke: { color: el.color, width: el.width } }];
    case 'arrow':
      return arrowPaints(el);
    case 'pen': {
      if (el.points.length === 0) return [];
      const path: PathCommand[] = el.points.map((p, idx) => [idx === 0 ? 'M' : 'L', p.x, p.y]);
      // A single point still leaves a dot: a line of no length with round ends.
      if (el.points.length === 1) path.push(['L', el.points[0].x, el.points[0].y]);
      return [{ path, stroke: { color: el.color, width: el.width } }];
    }
    case 'text':
      return el.fill ? [{ path: boxPath(el, TEXT_FILL_RADIUS), fill: el.color }] : [];
    case 'mosaic':
    case 'highlight':
    case 'watermark':
      return [];
  }
}

function fmt(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** The `d` attribute of an SVG path. */
export function toSvgPath(path: readonly PathCommand[]): string {
  return path
    .map((cmd) => (cmd.length === 1 ? cmd[0] : `${cmd[0]}${cmd.slice(1).map((n) => fmt(n as number)).join(' ')}`))
    .join('');
}

/** The part of a 2D canvas context that drawing a paint needs. */
export type PaintTarget = Pick<
  CanvasRenderingContext2D,
  | 'beginPath'
  | 'moveTo'
  | 'lineTo'
  | 'bezierCurveTo'
  | 'closePath'
  | 'fill'
  | 'stroke'
  | 'fillStyle'
  | 'strokeStyle'
  | 'lineWidth'
  | 'lineCap'
  | 'lineJoin'
>;

export function drawPaint(ctx: PaintTarget, paint: Paint): void {
  ctx.beginPath();
  for (const cmd of paint.path) {
    if (cmd[0] === 'M') ctx.moveTo(cmd[1], cmd[2]);
    else if (cmd[0] === 'L') ctx.lineTo(cmd[1], cmd[2]);
    else if (cmd[0] === 'C') ctx.bezierCurveTo(cmd[1], cmd[2], cmd[3], cmd[4], cmd[5], cmd[6]);
    else ctx.closePath();
  }
  if (paint.fill) {
    ctx.fillStyle = paint.fill;
    ctx.fill();
  }
  if (paint.stroke) {
    ctx.strokeStyle = paint.stroke.color;
    ctx.lineWidth = paint.stroke.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
}
