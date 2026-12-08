import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

export type EpubLightboxMedia =
  | { kind: 'img'; src: string; alt: string }
  | { kind: 'svg'; html: string; alt: string };

interface EpubImageLightboxProps {
  media: EpubLightboxMedia;
  onClose: () => void;
}

export function EpubImageLightbox({ media, onClose }: EpubImageLightboxProps) {
  const { t } = useTranslation('common');
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return (
    <div
      data-testid="epub-image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={media.alt || t('epub_viewer.lightbox_close')}
      onClick={onClose}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 p-6"
    >
      <div
        onClick={(e) => {
          e.stopPropagation();
          setZoomed((z) => !z);
        }}
        className={`flex items-center justify-center overflow-auto rounded-lg ${
          zoomed ? 'max-h-[90vh] max-w-[95vw] cursor-zoom-out' : 'max-h-[85vh] max-w-[92vw] cursor-zoom-in'
        }`}
      >
        {media.kind === 'img' ? (
          <img
            src={media.src}
            alt={media.alt}
            className={
              zoomed
                ? 'max-w-none rounded-lg shadow-2xl'
                : 'max-h-[85vh] max-w-[92vw] rounded-lg object-contain shadow-2xl'
            }
          />
        ) : (
          <div
            className="min-w-[320px] rounded-lg bg-white p-4 text-slate-900 shadow-2xl"
            dangerouslySetInnerHTML={{ __html: media.html }}
          />
        )}
      </div>
      {media.alt && (
        <span className="mt-2 rounded bg-black/60 px-3 py-1 text-xs text-white/90">
          {media.alt}
        </span>
      )}
    </div>
  );
}
