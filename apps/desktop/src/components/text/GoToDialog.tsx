import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

interface GoToDialogProps {
  open: boolean;
  error: string | null;
  onSubmit: (rawQuery: string) => void;
  onClose: () => void;
}

export function GoToDialog({ open, error, onSubmit, onClose }: GoToDialogProps) {
  const { t } = useTranslation('common');
  const [value, setValue] = useState('');
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && dialogRef.current?.contains(target)) {
        return;
      }
      if (target instanceof Element && target.closest('[data-testid="goto-toggle-btn"]')) {
        return;
      }
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    if (!value.trim()) return;
    onSubmit(value.trim());
  }

  return (
    <div
      ref={dialogRef}
      data-testid="goto-dialog"
      role="dialog"
      aria-label={t('text_viewer.goto_toggle')}
      className="ov-popover fixed end-6 top-16 z-40 flex w-80 flex-col gap-1.5 rounded-lg p-3 text-xs"
    >
      <form onSubmit={handleFormSubmit} className="flex items-center gap-1.5">
        <input
          ref={inputRef}
          data-testid="goto-input"
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onClose();
            }
          }}
          placeholder={t('text_viewer.goto_placeholder')}
          className="h-7 min-w-0 flex-1 rounded border border-[var(--ov-border)] bg-[var(--ov-bg)] px-2 font-mono text-xs text-[var(--ov-fg)] outline-none focus:border-[var(--ov-fg)]"
        />
        <button
          type="submit"
          data-testid="goto-submit-btn"
          className="rounded bg-[var(--ov-fg)] px-2.5 py-1 text-[11px] font-medium text-[var(--ov-bg)] hover:opacity-85"
        >
          {t('text_viewer.goto_submit')}
        </button>
      </form>
      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ov-muted)]">
        <span>{t('text_viewer.goto_hint')}</span>
        <button type="button" onClick={onClose} className="ov-btn-ghost px-1 text-[11px]">
          Esc
        </button>
      </div>
      {error && (
        <div
          data-testid="goto-error"
          className="text-[11px] font-medium text-[var(--ov-log-error)]"
        >
          {error}
        </div>
      )}
    </div>
  );
}
