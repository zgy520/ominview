import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { ImageDocumentInfo } from '../../types/image';

interface ImageExifSidebarProps {
  info: ImageDocumentInfo;
  imageElement: HTMLImageElement | null;
  imageSrc: string;
}

const HISTOGRAM_BINS = 64;

function drawHistogram(canvas: HTMLCanvasElement, img: HTMLImageElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return;
  }

  try {
    const sampleCanvas = document.createElement('canvas');
    const maxSample = 160;
    const scale = Math.min(1, maxSample / Math.max(img.naturalWidth, img.naturalHeight));
    const sw = Math.max(1, Math.round(img.naturalWidth * scale));
    const sh = Math.max(1, Math.round(img.naturalHeight * scale));
    sampleCanvas.width = sw;
    sampleCanvas.height = sh;
    const sctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!sctx) return;
    sctx.drawImage(img, 0, 0, sw, sh);
    const data = sctx.getImageData(0, 0, sw, sh).data;

    const rBins = new Uint32Array(HISTOGRAM_BINS);
    const gBins = new Uint32Array(HISTOGRAM_BINS);
    const bBins = new Uint32Array(HISTOGRAM_BINS);
    const lBins = new Uint32Array(HISTOGRAM_BINS);

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 8) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
      rBins[r >> 2] += 1;
      gBins[g >> 2] += 1;
      bBins[b >> 2] += 1;
      lBins[Math.min(HISTOGRAM_BINS - 1, luma >> 2)] += 1;
    }

    let maxCount = 1;
    for (let i = 1; i < HISTOGRAM_BINS - 1; i += 1) {
      maxCount = Math.max(maxCount, rBins[i], gBins[i], bBins[i], lBins[i]);
    }

    const drawChannel = (bins: Uint32Array, fill: string, stroke: string) => {
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < HISTOGRAM_BINS; i += 1) {
        const x = (i / (HISTOGRAM_BINS - 1)) * w;
        const norm = Math.min(1, bins[i] / maxCount);
        const y = h - norm * (h - 4);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    drawChannel(lBins, 'rgba(148, 163, 184, 0.22)', 'rgba(148, 163, 184, 0.55)');
    drawChannel(rBins, 'rgba(239, 68, 68, 0.20)', 'rgba(239, 68, 68, 0.72)');
    drawChannel(gBins, 'rgba(34, 197, 94, 0.20)', 'rgba(34, 197, 94, 0.72)');
    drawChannel(bBins, 'rgba(59, 130, 246, 0.20)', 'rgba(59, 130, 246, 0.72)');
  } catch {
    // Gracefully skip histogram if the image surface is unreadable or running in a headless test environment.
  }
}

export function ImageExifSidebar({
  info,
  imageElement,
  imageSrc,
}: ImageExifSidebarProps) {
  const { t, i18n } = useTranslation('common');
  const histCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = histCanvasRef.current;
    if (!canvas || !imageElement) return;

    const renderNow = () => drawHistogram(canvas, imageElement);
    if (imageElement.complete && imageElement.naturalWidth > 0) {
      renderNow();
    }
    imageElement.addEventListener('load', renderNow);
    return () => imageElement.removeEventListener('load', renderNow);
  }, [imageElement, imageSrc]);

  const formattedSize = new Intl.NumberFormat(i18n.language).format(info.file_size);
  const megapixels = ((info.width * info.height) / 1_000_000).toFixed(2);
  const cameraSummary = [info.exif.camera_make, info.exif.camera_model].filter(Boolean).join(' ');
  const exposureSummary = [
    info.exif.focal_length,
    info.exif.f_number,
    info.exif.exposure_time,
    info.exif.iso ? `ISO ${info.exif.iso}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <aside
      data-testid="image-exif-sidebar"
      className="w-72 shrink-0 overflow-auto border-s border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-4 text-xs"
    >
      <div className="mb-3">
        <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--ov-muted)]">
          <span>{t('image_viewer.meta_histogram')}</span>
          <span className="ov-num font-mono">
            {t('image_viewer.meta_megapixels', { mp: megapixels })}
          </span>
        </div>
        <div className="overflow-hidden rounded-md border border-[var(--ov-border-subtle)] bg-[var(--ov-surface)] p-1.5">
          <canvas
            ref={histCanvasRef}
            width={240}
            height={72}
            data-testid="image-histogram-canvas"
            className="block h-[72px] w-full"
          />
        </div>
      </div>

      <h2 className="mb-2 text-xs font-medium text-[var(--ov-muted)]">
        {t('image_viewer.meta_heading')}
      </h2>
      <dl className="flex flex-col divide-y divide-[var(--ov-border-subtle)]">
        <div className="flex justify-between gap-2 py-2">
          <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_dimensions')}</dt>
          <dd className="ov-num font-mono text-end">
            {info.width} × {info.height}
          </dd>
        </div>
        <div className="flex justify-between gap-2 py-2">
          <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_format')}</dt>
          <dd className="font-mono text-end">{info.format}</dd>
        </div>
        <div className="flex justify-between gap-2 py-2">
          <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_color')}</dt>
          <dd className="font-mono text-end">
            {info.color_space}
            {info.has_alpha ? ` · ${t('image_viewer.alpha_badge')}` : ''}
          </dd>
        </div>
        <div className="flex justify-between gap-2 py-2">
          <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_size')}</dt>
          <dd className="ov-num font-mono text-end">{formattedSize}</dd>
        </div>
        <div className="flex justify-between gap-2 py-2">
          <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_orientation')}</dt>
          <dd className="ov-num font-mono text-end">{info.exif.orientation}</dd>
        </div>
        <div className="flex justify-between gap-2 py-2">
          <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_camera')}</dt>
          <dd className="text-end">{cameraSummary || t('image_viewer.meta_none')}</dd>
        </div>
        <div className="flex justify-between gap-2 py-2">
          <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_date')}</dt>
          <dd className="ov-num font-mono text-end">
            {info.exif.date_time ?? t('image_viewer.meta_none')}
          </dd>
        </div>
        <div className="flex justify-between gap-2 py-2">
          <dt className="text-[var(--ov-muted)]">{t('image_viewer.meta_exposure')}</dt>
          <dd className="ov-num font-mono text-end">
            {exposureSummary || t('image_viewer.meta_none')}
          </dd>
        </div>
      </dl>
    </aside>
  );
}
