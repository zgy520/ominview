import type {
  ImageCheckerMode,
  ImageDocumentInfo,
  ImageFitKind,
  ImageStageBackdrop,
  ImageTabViewState,
} from '../../types/image';

export const MIN_IMAGE_SCALE = 0.02;
export const MAX_IMAGE_SCALE = 16;
export const MAX_VISIBLE_TILES = 36;
export const ZOOM_PRESETS = [0.25, 0.5, 1, 2, 4, 8] as const;

export interface TileCoord {
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export function clampImageScale(s: number): number {
  return Math.max(MIN_IMAGE_SCALE, Math.min(MAX_IMAGE_SCALE, s));
}

export function getEffectiveImageSize(
  docInfo: Pick<ImageDocumentInfo, 'width' | 'height'>,
  rotDeg: number,
): { effW: number; effH: number } {
  const normalized = ((rotDeg % 360) + 360) % 360;
  const rotatedSideways = normalized === 90 || normalized === 270;
  return {
    effW: Math.max(1, rotatedSideways ? docInfo.height : docInfo.width),
    effH: Math.max(1, rotatedSideways ? docInfo.width : docInfo.height),
  };
}

export function computeImageFitTransform(
  docInfo: Pick<ImageDocumentInfo, 'width' | 'height'>,
  rotDeg: number,
  stageW: number,
  stageH: number,
  kind: 'window' | 'width' = 'window',
): { scale: number; tx: number; ty: number } {
  const { effW, effH } = getEffectiveImageSize(docInfo, rotDeg);
  const pad = 36;
  const availW = Math.max(64, stageW - pad);
  const availH = Math.max(64, stageH - pad);
  if (kind === 'width') {
    const widthScale = clampImageScale(Math.min(availW / effW, 8));
    const scaledH = effH * widthScale;
    return {
      scale: widthScale,
      tx: stageW / 2,
      ty: scaledH > stageH ? scaledH / 2 : stageH / 2,
    };
  }
  const fitScale = clampImageScale(Math.min(availW / effW, availH / effH, 8));
  return {
    scale: fitScale,
    tx: stageW / 2,
    ty: stageH / 2,
  };
}

export function canImagePan(
  docInfo: Pick<ImageDocumentInfo, 'width' | 'height'> | null,
  scale: number,
  rotDeg: number,
  stageW: number,
  stageH: number,
): { x: boolean; y: boolean; any: boolean } {
  if (!docInfo || stageW <= 0 || stageH <= 0) {
    return { x: false, y: false, any: false };
  }
  const { effW, effH } = getEffectiveImageSize(docInfo, rotDeg);
  const x = effW * scale > stageW + 1;
  const y = effH * scale > stageH + 1;
  return { x, y, any: x || y };
}

/**
 * Locks fitted axes to the stage center and clamps overflowing axes strictly to the
 * image bounds so the image can never be dragged away into empty canvas.
 */
export function clampImagePan(
  tx: number,
  ty: number,
  scale: number,
  docInfo: Pick<ImageDocumentInfo, 'width' | 'height'> | null,
  rotDeg: number,
  stageW: number,
  stageH: number,
): { tx: number; ty: number } {
  if (!docInfo || stageW <= 0 || stageH <= 0) {
    return { tx, ty };
  }
  const { effW, effH } = getEffectiveImageSize(docInfo, rotDeg);
  const scaledW = effW * scale;
  const scaledH = effH * scale;
  const halfScaledW = scaledW / 2;
  const halfScaledH = scaledH / 2;

  const nextTx =
    scaledW <= stageW + 1
      ? stageW / 2
      : Math.max(stageW - halfScaledW, Math.min(halfScaledW, tx));
  const nextTy =
    scaledH <= stageH + 1
      ? stageH / 2
      : Math.max(stageH - halfScaledH, Math.min(halfScaledH, ty));

  return { tx: nextTx, ty: nextTy };
}

export function computeWheelZoomFactor(deltaY: number, ctrlKey: boolean): number {
  // Clamp extreme deltas from coarse mouse wheels while preserving smooth trackpad pinch precision.
  const clamped = Math.max(-180, Math.min(180, deltaY));
  const sensitivity = ctrlKey ? 0.0085 : 0.0018;
  return Math.exp(-clamped * sensitivity);
}

export function computeVisibleImageTiles(
  info: ImageDocumentInfo | null,
  scale: number,
  tx: number,
  ty: number,
  rotation: number,
  stageW: number,
  stageH: number,
): TileCoord[] {
  if (!info || !info.is_tiled) return [];
  const previewRatio = info.preview_width / Math.max(1, info.width);
  if (scale <= previewRatio * 1.15) {
    return [];
  }
  const rad = (-rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corners: [number, number][] = [
    [0, 0],
    [stageW, 0],
    [0, stageH],
    [stageW, stageH],
  ];
  let minLx = Infinity;
  let maxLx = -Infinity;
  let minLy = Infinity;
  let maxLy = -Infinity;
  for (const [cx, cy] of corners) {
    const vx = (cx - tx) / Math.max(MIN_IMAGE_SCALE, scale);
    const vy = (cy - ty) / Math.max(MIN_IMAGE_SCALE, scale);
    const lx = vx * cos - vy * sin + info.width / 2;
    const ly = vx * sin + vy * cos + info.height / 2;
    minLx = Math.min(minLx, lx);
    maxLx = Math.max(maxLx, lx);
    minLy = Math.min(minLy, ly);
    maxLy = Math.max(maxLy, ly);
  }

  const clampedMinX = Math.max(0, Math.min(info.width - 1, minLx));
  const clampedMaxX = Math.max(0, Math.min(info.width, maxLx));
  const clampedMinY = Math.max(0, Math.min(info.height - 1, minLy));
  const clampedMaxY = Math.max(0, Math.min(info.height, maxLy));
  if (clampedMaxX <= clampedMinX || clampedMaxY <= clampedMinY) return [];

  const ts = Math.max(1, info.tile_size);
  const tx0 = Math.max(0, Math.floor(clampedMinX / ts));
  const tx1 = Math.min(info.tile_cols - 1, Math.floor(Math.max(0, clampedMaxX - 1) / ts));
  const ty0 = Math.max(0, Math.floor(clampedMinY / ts));
  const ty1 = Math.min(info.tile_rows - 1, Math.floor(Math.max(0, clampedMaxY - 1) / ts));

  const cols = Math.max(0, tx1 - tx0 + 1);
  const rows = Math.max(0, ty1 - ty0 + 1);
  if (cols * rows > MAX_VISIBLE_TILES) return [];

  const out: TileCoord[] = [];
  for (let y = ty0; y <= ty1; y += 1) {
    for (let x = tx0; x <= tx1; x += 1) {
      const left = x * ts;
      const top = y * ts;
      out.push({
        x,
        y,
        left,
        top,
        width: Math.min(ts, info.width - left),
        height: Math.min(ts, info.height - top),
      });
    }
  }
  return out;
}

export function resolveStageBackdropStyle(stageBg: ImageStageBackdrop): {
  backgroundColor: string;
  isDarkBackdrop: boolean;
} {
  switch (stageBg) {
    case 'neutral':
      return { backgroundColor: '#52555c', isDarkBackdrop: true };
    case 'light':
      return { backgroundColor: '#f3f4f6', isDarkBackdrop: false };
    case 'dark':
      return { backgroundColor: '#1c1e23', isDarkBackdrop: true };
    case 'black':
      return { backgroundColor: '#090a0c', isDarkBackdrop: true };
    case 'auto':
    default:
      return { backgroundColor: 'var(--ov-img-stage-bg)', isDarkBackdrop: false };
  }
}

export function shouldRenderCheckerboard(
  checkerMode: ImageCheckerMode,
  info: Pick<ImageDocumentInfo, 'has_alpha' | 'is_svg'> | null,
): boolean {
  if (checkerMode === 'on') return true;
  if (checkerMode === 'off') return false;
  return Boolean(info?.has_alpha || info?.is_svg);
}

export function parsePersistedImageState(
  raw: Record<string, unknown> | null | undefined,
): ImageTabViewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const num = (v: unknown, def: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : def;

  let stageBg: ImageStageBackdrop = 'auto';
  if (
    raw.stageBg === 'auto' ||
    raw.stageBg === 'neutral' ||
    raw.stageBg === 'light' ||
    raw.stageBg === 'dark' ||
    raw.stageBg === 'black'
  ) {
    stageBg = raw.stageBg;
  } else if (raw.bgMode === 'light') {
    stageBg = 'light';
  } else if (raw.bgMode === 'dark') {
    stageBg = 'dark';
  }

  let checkerMode: ImageCheckerMode = 'auto';
  if (raw.checkerMode === 'auto' || raw.checkerMode === 'on' || raw.checkerMode === 'off') {
    checkerMode = raw.checkerMode;
  } else if (raw.bgMode === 'light' || raw.bgMode === 'dark') {
    checkerMode = 'off';
  }

  const parsedFitMode = typeof raw.fitMode === 'boolean' ? raw.fitMode : true;
  const parsedFitKind: ImageFitKind =
    raw.fitKind === 'window' || raw.fitKind === 'width' || raw.fitKind === 'custom'
      ? raw.fitKind
      : parsedFitMode
        ? 'window'
        : 'custom';

  return {
    scale: clampImageScale(num(raw.scale, 1)),
    tx: num(raw.tx, 450),
    ty: num(raw.ty, 310),
    rotation: num(raw.rotation, 0),
    flipH: typeof raw.flipH === 'boolean' ? raw.flipH : false,
    flipV: typeof raw.flipV === 'boolean' ? raw.flipV : false,
    stageBg,
    checkerMode,
    pixelated: typeof raw.pixelated === 'boolean' ? raw.pixelated : false,
    showFilmstrip: typeof raw.showFilmstrip === 'boolean' ? raw.showFilmstrip : false,
    showInfo: typeof raw.showInfo === 'boolean' ? raw.showInfo : false,
    fitMode: parsedFitKind !== 'custom',
    fitKind: parsedFitKind,
  };
}
