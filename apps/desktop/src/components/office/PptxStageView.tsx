import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { OfficeDocumentInfo, PptxSlideContent } from '../../types/engine';
import { IconExternalLink } from '../Icons';
import { ViewerMenuControls, ViewerStatusItems } from '../ShellSlots';
import { rewriteOfficeMediaHtml } from './officeHelpers';

export interface PptxStageViewProps {
  docId: number;
  info: OfficeDocumentInfo;
  slideIndex: number;
  activeSlide: PptxSlideContent | null;
  onSelectSlide: (slideIndex: number) => void;
  onPrevSlide: () => void;
  onNextSlide: () => void;
  onOpenWithDefaultApp: () => void;
}

export function PptxStageView({
  docId,
  info,
  slideIndex,
  activeSlide,
  onSelectSlide,
  onPrevSlide,
  onNextSlide,
  onOpenWithDefaultApp,
}: PptxStageViewProps) {
  const { t, i18n } = useTranslation('common');

  const slideHtmlWithMedia = useMemo(() => {
    if (!activeSlide?.html) return '';
    return rewriteOfficeMediaHtml(activeSlide.html, docId);
  }, [activeSlide?.html, docId]);

  const totalSlidesFmt = new Intl.NumberFormat(i18n.language).format(info.slide_count);
  const currentSlideFmt = new Intl.NumberFormat(i18n.language).format(slideIndex + 1);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="w-52 shrink-0 overflow-auto border-e border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-2.5 text-xs">
          <ul className="flex flex-col gap-1">
            {info.slides.map((s) => (
              <li key={s.slide_index}>
                <button
                  type="button"
                  onClick={() => onSelectSlide(s.slide_index)}
                  className={`w-full rounded px-2.5 py-2 text-start transition-colors ${
                    s.slide_index === slideIndex
                      ? 'bg-[var(--ov-surface)] font-medium text-[var(--ov-fg)]'
                      : 'text-[var(--ov-muted)] hover:bg-[var(--ov-surface)] hover:text-[var(--ov-fg)]'
                  }`}
                >
                  <div className="ov-num text-[10px] text-[var(--ov-muted)]">{s.slide_index + 1}</div>
                  <div className="truncate">{s.title}</div>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <div className="flex min-h-0 flex-1 items-center-safe justify-center-safe overflow-auto bg-[var(--ov-surface)] p-6">
          <div
            data-testid="pptx-slide-stage"
            style={{ aspectRatio: String(info.aspect_ratio || 16 / 9) }}
            className="ov-office-slide flex w-full max-w-4xl flex-col justify-center-safe overflow-auto rounded-sm border border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-8 shadow-md"
            dangerouslySetInnerHTML={{ __html: slideHtmlWithMedia }}
          />
        </div>
      </div>

      <ViewerMenuControls>
        <div className="ov-segmented">
          <button
            type="button"
            disabled={slideIndex <= 0}
            onClick={onPrevSlide}
            className="ov-seg-item disabled:opacity-40"
          >
            {t('office_viewer.prev_slide')}
          </button>
          <button
            type="button"
            disabled={slideIndex >= info.slide_count - 1}
            onClick={onNextSlide}
            className="ov-seg-item disabled:opacity-40"
          >
            {t('office_viewer.next_slide')}
          </button>
        </div>
        <button
          type="button"
          data-testid="office-open-default-btn"
          onClick={onOpenWithDefaultApp}
          title={t('office_viewer.open_default_app')}
          aria-label={t('office_viewer.open_default_app')}
          className="ov-btn-ghost"
        >
          <IconExternalLink size={13} />
          <span>{t('office_viewer.open_default_app')}</span>
        </button>
      </ViewerMenuControls>

      <ViewerStatusItems>
        <span className="ov-num font-mono text-[11px]">
          {t('office_viewer.slide_counter', {
            current: currentSlideFmt,
            total: totalSlidesFmt,
          })}
        </span>
        {info.has_complex_elements && (
          <span data-testid="office-complex-notice" className="text-[11px]">
            {t('office_viewer.complex_notice')}
          </span>
        )}
      </ViewerStatusItems>
    </div>
  );
}
