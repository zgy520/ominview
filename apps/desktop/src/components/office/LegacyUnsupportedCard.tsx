import { useTranslation } from 'react-i18next';
import { IconExternalLink } from '../Icons';

export interface LegacyUnsupportedCardProps {
  formatExt: string;
  onOpenWithDefaultApp: () => void;
}

export function LegacyUnsupportedCard({
  formatExt,
  onOpenWithDefaultApp,
}: LegacyUnsupportedCardProps) {
  const { t } = useTranslation('common');

  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <section
        data-testid="office-legacy-card"
        className="flex w-full max-w-lg flex-col gap-3 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-surface)] p-6"
      >
        <h2 className="text-base font-semibold text-[var(--ov-fg)]">
          {t('office_viewer.legacy_title', { ext: formatExt })}
        </h2>
        <p className="text-sm text-[var(--ov-muted)]">{t('office_viewer.legacy_desc')}</p>
        <div className="pt-1">
          <button
            type="button"
            data-testid="office-open-default-btn"
            onClick={onOpenWithDefaultApp}
            className="ov-btn-primary inline-flex items-center gap-1.5"
          >
            <IconExternalLink size={14} />
            <span>{t('office_viewer.open_default_app')}</span>
          </button>
        </div>
      </section>
    </div>
  );
}
