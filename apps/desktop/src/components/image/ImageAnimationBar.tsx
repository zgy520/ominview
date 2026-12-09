import { useTranslation } from 'react-i18next';
import { IconChevronLeft, IconChevronRight, IconPause, IconPlay } from '../Icons';

interface ImageAnimationBarProps {
  paused: boolean;
  frameIndex: number;
  frameCount: number | null;
  onTogglePause: () => void;
  onStepFrame: (delta: number) => void;
}

export function ImageAnimationBar({
  paused,
  frameIndex,
  frameCount,
  onTogglePause,
  onStepFrame,
}: ImageAnimationBarProps) {
  const { t } = useTranslation('common');

  return (
    <div
      data-testid="image-animation-bar"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="pointer-events-auto absolute bottom-3 start-3 z-20 inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/65 px-2 py-1 text-[11px] text-white shadow-lg backdrop-blur-md select-none"
    >
      <button
        type="button"
        data-testid="image-anim-toggle-btn"
        aria-label={paused ? t('image_viewer.anim_play') : t('image_viewer.anim_pause')}
        title={`${paused ? t('image_viewer.anim_play') : t('image_viewer.anim_pause')} (K)`}
        onClick={onTogglePause}
        className="flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-white/15"
      >
        {paused ? <IconPlay size={11} /> : <IconPause size={11} />}
      </button>

      <button
        type="button"
        data-testid="image-anim-prev-btn"
        aria-label={t('image_viewer.anim_prev_frame')}
        title={`${t('image_viewer.anim_prev_frame')} (,)`}
        onClick={() => onStepFrame(-1)}
        className="flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-white/15"
      >
        <IconChevronLeft size={12} />
      </button>

      <span className="ov-num min-w-10 text-center font-mono text-[11px] text-white/90">
        {frameCount && frameCount > 0
          ? `${frameIndex + 1} / ${frameCount}`
          : paused
            ? `${frameIndex + 1}`
            : t('image_viewer.animated_badge')}
      </span>

      <button
        type="button"
        data-testid="image-anim-next-btn"
        aria-label={t('image_viewer.anim_next_frame')}
        title={`${t('image_viewer.anim_next_frame')} (.)`}
        onClick={() => onStepFrame(1)}
        className="flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-white/15"
      >
        <IconChevronRight size={12} />
      </button>
    </div>
  );
}
