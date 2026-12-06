import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

export interface PdfSelectionMenuState {
  x: number;
  y: number;
  text: string;
  pageIndex: number;
}

interface PdfSelectionContextMenuProps {
  menu: PdfSelectionMenuState | null;
  onCopyRaw: (text: string) => void;
  onCopySmart: (text: string) => void;
  onSearchSelection: (text: string) => void;
  onAddBookmark: (text: string, pageIndex: number) => void;
  onClose: () => void;
}

export function PdfSelectionContextMenu({
  menu,
  onCopyRaw,
  onCopySmart,
  onSearchSelection,
  onAddBookmark,
  onClose,
}: PdfSelectionContextMenuProps) {
  const { t } = useTranslation('common');
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const clampedX = Math.max(8, Math.min(menu.x, vw - 240));
  const clampedY = Math.max(8, Math.min(menu.y, vh - 190));

  return (
    <div
      ref={menuRef}
      data-testid="pdf-selection-context-menu"
      role="menu"
      style={{ left: `${clampedX}px`, top: `${clampedY}px` }}
      className="ov-popover fixed z-50 flex min-w-52 flex-col gap-0.5 rounded-lg p-1.5 text-xs"
    >
      <button
        type="button"
        role="menuitem"
        data-testid="pdf-ctx-copy-raw"
        onClick={() => {
          onCopyRaw(menu.text);
          onClose();
        }}
        className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-start text-[var(--ov-popover-fg)] hover:bg-[var(--ov-popover-hover)]"
      >
        <span>{t('pdf_viewer.ctx_copy_raw')}</span>
        <kbd className="ov-kbd">Ctrl+C</kbd>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="pdf-ctx-copy-smart"
        onClick={() => {
          onCopySmart(menu.text);
          onClose();
        }}
        className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-start text-[var(--ov-popover-fg)] hover:bg-[var(--ov-popover-hover)]"
      >
        <span>{t('pdf_viewer.ctx_copy_smart')}</span>
      </button>

      <div className="my-0.5 h-px bg-[var(--ov-border-subtle)]" />

      <button
        type="button"
        role="menuitem"
        data-testid="pdf-ctx-search"
        onClick={() => {
          onSearchSelection(menu.text);
          onClose();
        }}
        className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-start text-[var(--ov-popover-fg)] hover:bg-[var(--ov-popover-hover)]"
      >
        <span>{t('pdf_viewer.ctx_search_selection')}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="pdf-ctx-bookmark"
        onClick={() => {
          onAddBookmark(menu.text, menu.pageIndex);
          onClose();
        }}
        className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-start text-[var(--ov-popover-fg)] hover:bg-[var(--ov-popover-hover)]"
      >
        <span>{t('pdf_viewer.ctx_add_bookmark')}</span>
      </button>
    </div>
  );
}
