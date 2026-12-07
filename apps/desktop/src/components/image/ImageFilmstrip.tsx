import { useEffect, useRef } from 'react';
import { buildImageAssetUrl } from '../../services/engineClient';
import type { ImageSiblingItem } from '../../types/image';

interface ImageFilmstripProps {
  docId: number;
  currentUri: string;
  siblings: ImageSiblingItem[];
  onSelectUri: (uri: string) => void;
}

export function ImageFilmstrip({
  docId,
  currentUri,
  siblings,
  onSelectUri,
}: ImageFilmstripProps) {
  const activeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const el = activeBtnRef.current;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    }
  }, [currentUri]);

  if (siblings.length <= 1) return null;

  return (
    <div
      data-testid="image-filmstrip"
      className="flex h-16 shrink-0 items-center gap-1.5 overflow-x-auto border-t border-[var(--ov-border-subtle)] bg-[var(--ov-chrome)] px-3 py-1.5"
    >
      {siblings.map((item) => {
        const isCurrent = item.uri === currentUri;
        const thumbSrc = buildImageAssetUrl(
          docId,
          `sibling-thumb?uri=${encodeURIComponent(item.uri)}`,
        );
        return (
          <button
            key={item.uri}
            ref={isCurrent ? activeBtnRef : undefined}
            type="button"
            title={item.display_name}
            aria-current={isCurrent ? 'true' : undefined}
            data-testid={isCurrent ? 'image-filmstrip-active' : 'image-filmstrip-item'}
            onClick={() => {
              if (!isCurrent) onSelectUri(item.uri);
            }}
            className={`group relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-[var(--ov-img-stage-bg)] transition-all ${
              isCurrent
                ? 'border-[var(--ov-fg)] ring-2 ring-[var(--ov-fg)]/25'
                : 'border-[var(--ov-border-subtle)] opacity-75 hover:border-[var(--ov-border)] hover:opacity-100'
            }`}
          >
            <img
              src={thumbSrc}
              alt={item.display_name}
              loading="lazy"
              draggable={false}
              className="h-full w-full object-contain"
            />
          </button>
        );
      })}
    </div>
  );
}
