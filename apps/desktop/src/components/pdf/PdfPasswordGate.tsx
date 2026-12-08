import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { IconLock } from '../Icons';

interface PdfPasswordGateProps {
  title: string;
  submitting: boolean;
  error: string | null;
  onUnlock: (password: string) => Promise<void>;
  onClearError?: () => void;
}

export function PdfPasswordGate({
  title,
  submitting,
  error,
  onUnlock,
  onClearError,
}: PdfPasswordGateProps) {
  const { t } = useTranslation('common');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!password || submitting) return;
    await onUnlock(password);
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 items-center-safe justify-center-safe overflow-auto bg-[var(--ov-surface)] p-6">
      <section
        data-testid="pdf-password-gate"
        className="flex w-full max-w-md flex-col gap-4 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-bg)] p-6 shadow-sm"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--ov-surface)] text-[var(--ov-fg)]">
            <IconLock size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-[var(--ov-fg)]">
              {t('pdf_viewer.password_title')}
            </h2>
            <p className="mt-1 truncate text-xs text-[var(--ov-muted)]" title={title}>
              {t('pdf_viewer.password_desc', { title })}
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              data-testid="pdf-password-input"
              type={showPassword ? 'text' : 'password'}
              value={password}
              disabled={submitting}
              autoComplete="off"
              placeholder={t('pdf_viewer.password_placeholder')}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) onClearError?.();
              }}
              className="h-9 min-w-0 flex-1 rounded border border-[var(--ov-border)] bg-[var(--ov-bg)] px-3 text-sm text-[var(--ov-fg)] outline-none focus:border-[var(--ov-fg)] disabled:opacity-50"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="ov-btn-ghost h-9 px-2.5 text-xs"
            >
              {showPassword
                ? t('pdf_viewer.password_hide')
                : t('pdf_viewer.password_show')}
            </button>
          </div>

          {error && (
            <div
              data-testid="pdf-password-error"
              role="alert"
              className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-[var(--ov-muted)]">
              {t('pdf_viewer.password_session_hint')}
            </span>
            <button
              type="submit"
              data-testid="pdf-password-submit"
              disabled={submitting || password.length === 0}
              className="rounded bg-[var(--ov-accent)] px-4 py-1.5 text-xs font-medium text-[var(--ov-bg)] hover:opacity-90 disabled:opacity-40"
            >
              {submitting ? t('pdf_viewer.password_unlocking') : t('pdf_viewer.password_submit')}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
