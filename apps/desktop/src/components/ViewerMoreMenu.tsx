import type { ReactNode, RefObject } from 'react';
import { IconMore } from './Icons';

export interface ViewerMoreMenuProps {
  wrapRef?: RefObject<HTMLDivElement | null>;
  open: boolean;
  active?: boolean;
  label: string;
  onToggle: () => void;
  buttonTestId?: string;
  menuTestId?: string;
  menuClassName?: string;
  children: ReactNode;
}

/**
 * Pure-props `⋯` more-tools trigger + popover container aligned with the Markdown `.ov-md-tool`
 * pattern. Intentionally omits native `title` so CSS hover/focus tooltips stay single-sourced.
 */
export function ViewerMoreMenu({
  wrapRef,
  open,
  active = false,
  label,
  onToggle,
  buttonTestId,
  menuTestId,
  menuClassName = 'w-60',
  children,
}: ViewerMoreMenuProps) {
  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        data-testid={buttonTestId}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onToggle}
        className={`ov-btn-ghost ov-md-tool ${open || active ? 'ov-btn-ghost-active' : ''}`}
      >
        <IconMore />
      </button>
      {open && (
        <div
          data-testid={menuTestId}
          role="menu"
          className={`ov-popover absolute end-0 top-full z-40 mt-1 flex flex-col gap-0.5 rounded-lg p-1.5 text-xs ${menuClassName}`}
        >
          {children}
        </div>
      )}
    </div>
  );
}
