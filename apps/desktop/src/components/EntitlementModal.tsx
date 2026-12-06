import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EntitlementStatus } from '../types/engine';

interface EntitlementModalProps {
  open: boolean;
  onClose: () => void;
  entitlement: EntitlementStatus;
  adPrivacyConsent: boolean;
  onToggleAdPrivacy: (granted: boolean) => Promise<void>;
  onApplyToken: (tokenJson: string) => Promise<void>;
  onClearToken: () => Promise<void>;
}

export function EntitlementModal({
  open,
  onClose,
  entitlement,
  adPrivacyConsent,
  onToggleAdPrivacy,
  onApplyToken,
  onClearToken,
}: EntitlementModalProps) {
  const { t } = useTranslation('common');
  const [tokenText, setTokenText] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!open) return null;

  async function handleApply() {
    if (!tokenText.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await onApplyToken(tokenText);
      setStatusMessage(t('entitlement.token_applied'));
      setTokenText('');
    } catch (err) {
      const code = (err as { code?: string })?.code ?? 'ENTITLEMENT_REQUIRED';
      setErrorMessage(t(`errors.${code}`, (err as { params?: Record<string, unknown> })?.params ?? {}));
    } finally {
      setBusy(false);
    }
  }

  async function handleClear() {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await onClearToken();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      data-testid="entitlement-modal-backdrop"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="entitlement-modal"
        onClick={(e) => e.stopPropagation()}
        className="ov-popover flex w-full max-w-lg flex-col gap-4 rounded-xl p-5"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--ov-fg)]">
            {t('entitlement.modal_title')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[var(--ov-border)] px-2.5 py-1 text-xs hover:bg-[var(--ov-popover-hover)]"
          >
            {t('entitlement.close')}
          </button>
        </div>

        <div className="rounded border border-[var(--ov-border)] bg-[var(--ov-surface)] p-3 text-sm">
          <div className="font-medium text-[var(--ov-fg)]">
            {t('entitlement.current_tier', { tier: entitlement.tier })}
          </div>
          {entitlement.offline_grace_active && (
            <div className="mt-1 text-xs text-amber-600">{t('entitlement.grace_active')}</div>
          )}
        </div>

        <div className="flex flex-col gap-2 rounded border border-[var(--ov-border)] bg-[var(--ov-surface)] p-3">
          <div className="text-xs font-semibold text-[var(--ov-fg)]">
            {t('entitlement.privacy_title')}
          </div>
          <p className="text-xs text-[var(--ov-muted)]">{t('entitlement.privacy_desc')}</p>
          <label className="mt-1 flex items-center gap-2 text-xs text-[var(--ov-fg)]">
            <input
              type="checkbox"
              checked={adPrivacyConsent}
              onChange={(e) => void onToggleAdPrivacy(e.target.checked)}
            />
            <span>{t('entitlement.privacy_toggle')}</span>
          </label>
        </div>

        <div className="flex flex-col gap-2">
          <label className="text-xs font-medium text-[var(--ov-fg)]">
            {t('entitlement.token_label')}
          </label>
          <textarea
            rows={3}
            value={tokenText}
            onChange={(e) => setTokenText(e.target.value)}
            placeholder={t('entitlement.token_placeholder')}
            className="w-full rounded border border-[var(--ov-border)] bg-[var(--ov-surface)] p-2 font-mono text-xs text-[var(--ov-fg)] outline-none focus:border-[var(--ov-accent)]"
          />
          {statusMessage && <div className="text-xs text-green-600">{statusMessage}</div>}
          {errorMessage && <div className="text-xs text-[var(--ov-danger)]">{errorMessage}</div>}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || !tokenText.trim()}
              onClick={() => void handleApply()}
              className="rounded-md bg-[var(--ov-fg)] px-3 py-1.5 text-xs font-medium text-[var(--ov-bg)] transition-opacity hover:opacity-85 disabled:opacity-40"
            >
              {t('entitlement.apply_token')}
            </button>
            {entitlement.tier !== 'free' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleClear()}
                className="rounded border border-[var(--ov-border)] bg-[var(--ov-surface)] px-3 py-1.5 text-xs text-[var(--ov-fg)]"
              >
                {t('entitlement.clear_token')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
