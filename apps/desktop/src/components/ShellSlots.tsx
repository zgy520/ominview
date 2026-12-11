import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface ShellSlotsValue {
  menuSlot: HTMLElement | null;
  statusSlot: HTMLElement | null;
}

export const ShellSlotsContext = createContext<ShellSlotsValue>({
  menuSlot: null,
  statusSlot: null,
});

interface ShellSlotsProviderProps {
  menuSlot: HTMLElement | null;
  statusSlot: HTMLElement | null;
  children: ReactNode;
}

export function ShellSlotsProvider({
  menuSlot,
  statusSlot,
  children,
}: ShellSlotsProviderProps) {
  // A new value would re-render every slot consumer (the viewer's menu and status items) on
  // each shell render.
  const value = useMemo(() => ({ menuSlot, statusSlot }), [menuSlot, statusSlot]);
  return <ShellSlotsContext.Provider value={value}>{children}</ShellSlotsContext.Provider>;
}

/**
 * Portals document-specific controls into the shell's Row 2 menu bar when mounted inside App,
 * or falls back to an inline toolbar when a viewer is rendered standalone in tests.
 */
export function ViewerMenuControls({ children }: { children: ReactNode }) {
  const { menuSlot } = useContext(ShellSlotsContext);
  if (menuSlot) {
    return createPortal(children, menuSlot);
  }
  return (
    <div data-testid="viewer-inline-menu" className="ov-toolbar">
      <div className="flex flex-wrap items-center gap-1">{children}</div>
    </div>
  );
}

/**
 * Portals document-specific live metrics into the shell's bottom status bar when mounted inside App,
 * or falls back to an inline status bar when a viewer is rendered standalone in tests.
 */
export function ViewerStatusItems({ children }: { children: ReactNode }) {
  const { statusSlot } = useContext(ShellSlotsContext);
  if (statusSlot) {
    return createPortal(children, statusSlot);
  }
  return (
    <div data-testid="viewer-inline-status" className="ov-statusbar">
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}
