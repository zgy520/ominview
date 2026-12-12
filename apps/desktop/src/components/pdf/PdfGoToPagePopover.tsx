import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PdfPageMetric } from '../../types/engine';

interface PdfGoToPagePopoverProps {
  open: boolean;
  currentPage: number;
  pageCount: number;
  pages?: PdfPageMetric[];
  onJump: (pageIndex: number) => void;
  onClose: () => void;
}

export function resolvePageQuery(
  raw: string,
  pageCount: number,
  pages?: PdfPageMetric[],
): number | null {
  const trimmed = raw.trim();
  if (!trimmed || pageCount <= 0) return null;

  // 1. Exact case-insensitive match against PDF Page Labels (e.g., "iv", "A-1")
  if (pages && pages.length > 0) {
    const lower = trimmed.toLowerCase();
    const labelHit = pages.find((p) => p.label?.trim().toLowerCase() === lower);
    if (labelHit) {
      return labelHit.page_index;
    }
  }

  // 2. 1-based physical page number
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= pageCount) {
      return parsed - 1;
    }
  }

  return null;
}

export function PdfGoToPagePopover({
  open,
  currentPage,
  pageCount,
  pages,
  onJump,
  onClose,
}: PdfGoToPagePopoverProps) {
  const { t, i18n } = useTranslation('common');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    const curLabel = pages?.[currentPage]?.label?.trim();
    setValue(curLabel || String(currentPage + 1));
    setError(null);
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, [open, currentPage, pages]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && dialogRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-testid="pdf-page-jump-trigger"]')) {
        return;
      }
      onClose();
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [open, onClose]);

  if (!open) return null;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const targetIdx = resolvePageQuery(value, pageCount, pages);
    if (targetIdx === null) {
      setError(
        t('pdf_viewer.goto_page_invalid', {
          total: new Intl.NumberFormat(i18n.language).format(pageCount),
        }),
      );
      return;
    }
    onJump(targetIdx);
    onClose();
  }

  return (
    <div
      ref={dialogRef}
      data-testid="pdf-goto-dialog"
      role="dialog"
      aria-label={t('pdf_viewer.goto_page_title')}
      className="ov-popover fixed bottom-10 end-6 z-40 flex w-72 flex-col gap-1.5 rounded-lg p-3 text-xs"
    >
      <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--ov-fg)]">
        <span>{t('pdf_viewer.goto_page_title')}</span>
        <kbd className="ov-kbd">Ctrl+G</kbd>
      </div>
      <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
        <input
          ref={inputRef}
          data-testid="pdf-goto-input"
          type="text"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onClose();
            }
          }}
          placeholder={t('pdf_viewer.goto_page_placeholder', {
            total: new Intl.NumberFormat(i18n.language).format(pageCount),
          })}
          className="h-7 min-w-0 flex-1 rounded border border-[var(--ov-border)] bg-[var(--ov-bg)] px-2 font-mono text-xs text-[var(--ov-fg)] outline-none focus:border-[var(--ov-fg)]"
        />
        <button
          type="submit"
          data-testid="pdf-goto-submit"
          className="rounded bg-[var(--ov-fg)] px-2.5 py-1 text-[11px] font-medium text-[var(--ov-bg)] hover:opacity-85"
        >
          {t('pdf_viewer.goto_page_submit')}
        </button>
      </form>
      {error && (
        <div data-testid="pdf-goto-error" className="text-[11px] font-medium text-[var(--ov-danger)]">
          {error}
        </div>
      )}
    </div>
  );
}
