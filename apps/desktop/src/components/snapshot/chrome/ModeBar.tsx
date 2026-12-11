import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { StageMonitor } from '../model/frame';
import { StageWidget } from './StageWidget';

export function ModeBar({ monitor, scroll, onChange }: {
  monitor: StageMonitor; scroll: boolean; onChange: (scroll: boolean) => void;
}) {
  const { t } = useTranslation();
  const { rect, scale } = monitor;
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  return <StageWidget left={(rect.left + rect.right) / 2} top={rect.top + Math.round(5 * scale)} scale={scale}
    testId="snapshot-mode-bar" className="z-40" style={{ cursor: 'default' }}>
    <div role="group" aria-label={t('snapshot.toolbar_label')} onPointerDown={e => e.stopPropagation()}
      className="relative flex w-max min-w-0 items-center gap-3 overflow-hidden rounded-lg px-2 text-white"
      style={{ height: 48, maxWidth: (rect.right - rect.left) / scale, transform: `translate(calc(-50% + ${offset.x}px), ${offset.y}px)`, background: 'rgba(23,26,29,.6)' }}>
      <span aria-hidden="true" className="cursor-move touch-none px-1" onPointerDown={e => {
        if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
      }} onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const bar = e.currentTarget.parentElement!;
        const limit = Math.max(0, ((rect.right - rect.left) / scale - bar.offsetWidth) / 2);
        const ratio = bar.offsetWidth / (bar.getBoundingClientRect().width || bar.offsetWidth);
        setOffset(p => ({ x: Math.min(limit, Math.max(-limit, p.x + e.movementX * ratio)), y: Math.max(0, Math.min((rect.bottom - rect.top) / scale - 54, p.y + e.movementY * ratio)) }));
      }}>⠿</span>
      {[false, true].map(mode => <button key={String(mode)} type="button" aria-pressed={scroll === mode}
        className={`h-8 min-w-0 truncate rounded-md px-3 text-lg ${scroll === mode ? 'bg-white text-black' : ''}`}
        onClick={() => onChange(mode)}>{t(mode ? 'snapshot.action_scroll' : 'snapshot.mode_still')}</button>)}
    </div>
  </StageWidget>;
}
