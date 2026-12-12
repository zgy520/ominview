import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engineClient } from '../../services/engineClient';
import type { ContentWidthMode, OfficeDocumentInfo } from '../../types/engine';
import { IconExternalLink, IconSidebar } from '../Icons';
import { ViewerMenuControls, ViewerStatusItems } from '../ShellSlots';
import { rewriteOfficeMediaHtml } from './officeHelpers';

export interface DocxReaderViewProps {
  docId: number;
  info: OfficeDocumentInfo;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  paragraphIndex: number;
  onSelectParagraph: (paragraphIndex: number) => void;
  docxWidthMode: ContentWidthMode;
  onCycleWidthMode: () => void;
  onOpenWithDefaultApp: () => void;
}

export function DocxReaderView({
  docId,
  info,
  outlineOpen,
  onToggleOutline,
  paragraphIndex,
  onSelectParagraph,
  docxWidthMode,
  onCycleWidthMode,
  onOpenWithDefaultApp,
}: DocxReaderViewProps) {
  const { t } = useTranslation('common');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [rawHtml, setRawHtml] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState<boolean>(false);

  useEffect(() => {
    const controller = new AbortController();
    setRawHtml(null);
    setLoadFailed(false);
    void engineClient
      .officeFetchDocxHtml(docId, { signal: controller.signal })
      .then((html) => {
        if (!controller.signal.aborted) {
          setRawHtml(html);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoadFailed(true);
        }
      });
    return () => {
      controller.abort();
    };
  }, [docId]);

  const docxHtmlWithMedia = useMemo(() => {
    if (!rawHtml) return '';
    return rewriteOfficeMediaHtml(rawHtml, docId);
  }, [rawHtml, docId]);

  // Scroll to restored DOCX paragraph once formatted HTML is mounted
  useEffect(() => {
    if (!rawHtml || paragraphIndex <= 0) return;
    const el = stageRef.current?.querySelector(`#ov-p-${paragraphIndex}`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView();
    }
  }, [rawHtml, paragraphIndex]);

  const docxWidthClass =
    docxWidthMode === 'full'
      ? 'max-w-none'
      : docxWidthMode === 'wide'
        ? 'max-w-5xl'
        : 'max-w-3xl';

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {outlineOpen && (
          <aside
            data-testid="docx-outline-sidebar"
            className="w-60 shrink-0 overflow-auto border-e border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-3 text-xs"
          >
            {info.docx_outline.length === 0 ? (
              <p className="text-[var(--ov-muted)]">{t('office_viewer.empty_outline')}</p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {info.docx_outline.map((item) => (
                  <li key={`${item.paragraph_index}-${item.title}`}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectParagraph(item.paragraph_index);
                        const target = stageRef.current?.querySelector(
                          `#ov-p-${item.paragraph_index}`,
                        );
                        target?.scrollIntoView?.({ behavior: 'smooth' });
                      }}
                      style={{ paddingInlineStart: `${Math.max(1, item.level) * 8}px` }}
                      className="w-full rounded py-1 pe-2 text-start text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-surface)] hover:text-[var(--ov-fg)]"
                    >
                      {item.title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}

        <div ref={stageRef} className="min-h-0 flex-1 overflow-auto bg-[var(--ov-surface)] p-6">
          {loadFailed ? (
            <div className="flex min-h-full items-center-safe justify-center-safe p-6 text-sm text-[var(--ov-muted)]">
              {t('office_viewer.docx_load_failed')}
            </div>
          ) : rawHtml === null ? (
            <div className="flex min-h-full items-center-safe justify-center-safe p-6 text-sm text-[var(--ov-muted)]">
              {t('office_viewer.loading')}
            </div>
          ) : (
            <article
              data-testid="docx-content-article"
              className={`ov-office-doc mx-auto ${docxWidthClass} overflow-x-auto rounded-sm border border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-8 text-sm shadow-sm`}
              dangerouslySetInnerHTML={{ __html: docxHtmlWithMedia }}
            />
          )}
        </div>
      </div>

      <ViewerMenuControls>
        <button
          type="button"
          onClick={onToggleOutline}
          className={`ov-btn-ghost ${outlineOpen ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconSidebar size={13} />
          <span>{t('office_viewer.outline_toggle')}</span>
        </button>
        <button
          type="button"
          data-testid="docx-width-btn"
          onClick={onCycleWidthMode}
          className={`ov-btn-ghost ${docxWidthMode !== 'standard' ? 'ov-btn-ghost-active' : ''}`}
        >
          {t(`text_viewer.md_width_${docxWidthMode}`)}
        </button>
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
        {info.has_complex_elements && (
          <span data-testid="office-complex-notice" className="text-[11px]">
            {t('office_viewer.complex_notice')}
          </span>
        )}
      </ViewerStatusItems>
    </div>
  );
}
