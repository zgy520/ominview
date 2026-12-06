import { useLayoutEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { TextLineSlice } from '../../types/engine';
import { clampContextMenuPosition } from '../../utils/contextMenuPosition';
import type { TextLineContextMenuPayload } from './TextLineViewport';

export interface TextContextMenuProps {
  menu: TextLineContextMenuPayload | null;
  menuRef: RefObject<HTMLDivElement | null>;
  onHighlightSelection: (text: string) => void;
  onQuickFilter: (kind: 'include' | 'exclude', token: string) => void;
  onInspectLine: (line: TextLineSlice) => void;
  onClose: () => void;
}

export function TextContextMenu({
  menu,
  menuRef,
  onHighlightSelection,
  onQuickFilter,
  onInspectLine,
  onClose,
}: TextContextMenuProps) {
  const { t } = useTranslation('common');
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu) {
      setPos(null);
      return;
    }
    const estW = 200;
    const estH = menu.selectedText ? 156 : 44;
    const el = menuRef.current;
    const rect = el ? el.getBoundingClientRect() : null;
    const w = rect && rect.width > 0 ? rect.width : estW;
    const h = rect && rect.height > 0 ? rect.height : estH;
    setPos(clampContextMenuPosition(menu.x, menu.y, w, h));
  }, [menu, menuRef]);

  if (!menu) return null;

  const fallbackPos = clampContextMenuPosition(
    menu.x,
    menu.y,
    200,
    menu.selectedText ? 156 : 44,
  );
  const effectivePos = pos ?? fallbackPos;

  return (
    <div
      ref={menuRef}
      data-testid="log-context-menu"
      role="menu"
      style={{ left: `${effectivePos.x}px`, top: `${effectivePos.y}px` }}
      onClick={(e) => e.stopPropagation()}
      className="ov-popover fixed z-50 flex min-w-44 flex-col gap-0.5 rounded-lg p-1 text-xs"
    >
      {menu.selectedText && (
        <>
          <button
            type="button"
            role="menuitem"
            data-testid="ctx-highlight-selection"
            onClick={() => {
              onHighlightSelection(menu.selectedText);
              onClose();
            }}
            className="ov-menu-item text-start"
          >
            {t('text_viewer.ctx_highlight')}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="ctx-filter-include"
            onClick={() => {
              onQuickFilter('include', menu.selectedText);
              onClose();
            }}
            className="ov-menu-item text-start"
          >
            {t('text_viewer.ctx_filter_include')}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="ctx-filter-exclude"
            onClick={() => {
              onQuickFilter('exclude', menu.selectedText);
              onClose();
            }}
            className="ov-menu-item text-start"
          >
            {t('text_viewer.ctx_filter_exclude')}
          </button>
          <div className="my-0.5 border-t border-[var(--ov-border-subtle)]" />
        </>
      )}
      <button
        type="button"
        role="menuitem"
        data-testid="ctx-inspect-line"
        onClick={() => {
          onInspectLine(menu.line);
          onClose();
        }}
        className="ov-menu-item text-start"
      >
        {t('text_viewer.ctx_inspect_line')}
      </button>
    </div>
  );
}
