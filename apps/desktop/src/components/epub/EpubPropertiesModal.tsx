import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { rewriteEpubResourceUrls } from '../../services/engineClient';
import type { EpubBookInfo } from '../../types/epub';

interface EpubPropertiesModalProps {
  open: boolean;
  docId: number;
  book: EpubBookInfo;
  fallbackTitle: string;
  fileSizeBytes: number | null;
  onClose: () => void;
}

function formatBytes(bytes: number | null, locale: string): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${new Intl.NumberFormat(locale).format(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let val = bytes / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  const num = new Intl.NumberFormat(locale, { maximumFractionDigits: val < 10 ? 1 : 0 }).format(val);
  return `${num} ${units[u]}`;
}

export function EpubPropertiesModal({
  open,
  docId,
  book,
  fallbackTitle,
  fileSizeBytes,
  onClose,
}: EpubPropertiesModalProps) {
  const { t, i18n } = useTranslation('common');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const coverUrl = book.cover_href
    ? rewriteEpubResourceUrls(`omniview-epub://res/${book.cover_href}`, docId)
    : null;
  const layoutLabel =
    book.rendition_layout === 'pre-paginated'
      ? t('epub_viewer.prop_layout_fixed')
      : t('epub_viewer.prop_layout_reflowable');

  const estMinutes =
    typeof book.total_spine_bytes === 'number' && book.total_spine_bytes > 0
      ? Math.max(1, Math.round(book.total_spine_bytes / 1800))
      : null;

  const rows: Array<[string, string]> = [
    [t('epub_viewer.prop_author'), book.author || '—'],
    [t('epub_viewer.prop_publisher'), book.publisher || '—'],
    [t('epub_viewer.prop_language'), book.language || '—'],
    ...(book.epub_version ? [[t('epub_viewer.prop_version'), `EPUB ${book.epub_version}`] as [string, string]] : []),
    ...(book.pub_date ? [[t('epub_viewer.prop_pub_date'), book.pub_date] as [string, string]] : []),
    [t('epub_viewer.prop_identifier'), book.unique_identifier || '—'],
    [t('epub_viewer.prop_layout'), layoutLabel],
    [
      t('epub_viewer.prop_chapters'),
      new Intl.NumberFormat(i18n.language).format(book.spine_count),
    ],
    ...(estMinutes !== null
      ? [
          [
            t('epub_viewer.prop_read_time'),
            t('epub_viewer.read_minutes', {
              count: estMinutes,
            }),
          ] as [string, string],
        ]
      : []),
    [t('epub_viewer.prop_file_size'), formatBytes(fileSizeBytes, i18n.language)],
    ...(book.subjects && book.subjects.length > 0
      ? [[t('epub_viewer.prop_subjects'), book.subjects.join(', ')] as [string, string]]
      : []),
    ...(book.rights ? [[t('epub_viewer.prop_rights'), book.rights] as [string, string]] : []),
  ];

  return (
    <div
      data-testid="epub-properties-modal"
      role="dialog"
      aria-modal="true"
      aria-label={t('epub_viewer.properties_title')}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ov-popover flex max-h-[85vh] w-full max-w-md flex-col gap-3 overflow-auto rounded-xl p-4 text-xs text-[var(--ov-popover-fg)]"
      >
        <div className="flex items-start justify-between gap-2 border-b border-[var(--ov-border-subtle)] pb-2.5">
          <div className="flex min-w-0 items-start gap-3">
            {coverUrl && (
              <img
                src={coverUrl}
                alt={book.title || fallbackTitle}
                className="h-16 w-12 shrink-0 rounded border border-[var(--ov-border-subtle)] object-cover"
              />
            )}
            <div className="min-w-0 flex-1 wrap-anywhere">
              <div className="text-sm font-semibold text-[var(--ov-fg)]">
                {book.title || fallbackTitle}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--ov-muted)]">
                {t('epub_viewer.properties_title')}
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label={t('epub_viewer.close')}
            onClick={onClose}
            className="ov-btn-ghost h-6 shrink-0 px-2"
          >
            ✕
          </button>
        </div>

        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
          {rows.map(([label, val]) => (
            <div key={label} className="contents">
              <dt className="text-[var(--ov-muted)]">{label}</dt>
              <dd className="min-w-0 break-all text-end font-medium text-[var(--ov-fg)]">{val}</dd>
            </div>
          ))}
        </dl>

        {book.description && (
          <div className="border-t border-[var(--ov-border-subtle)] pt-2">
            <div className="mb-1 text-[11px] text-[var(--ov-muted)]">
              {t('epub_viewer.prop_description')}
            </div>
            <p className="max-h-28 overflow-auto wrap-anywhere leading-relaxed text-[var(--ov-fg)]">
              {book.description}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
