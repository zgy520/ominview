import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FileContextMenuActions } from '../FileContextMenuActions';
import {
  IconCopy,
  IconFitPage,
  IconPrint,
  IconRotateCcw,
  IconRotateCw,
} from '../Icons';

interface ImageContextMenuProps {
  x: number;
  y: number;
  onClose: () => void;
  onCopyImage: () => void;
  onPrint: () => void;
  onFitWindow: () => void;
  onActualSize: () => void;
  onRotateCcw: () => void;
  onRotateCw: () => void;
  onReload?: () => void;
  onOpenWithDefaultApp?: () => void;
  onCopyPath: () => void;
  onRevealInFolder: () => void;
  onCloseTab?: () => void;
}

export function ImageContextMenu({
  x,
  y,
  onClose,
  onCopyImage,
  onPrint,
  onFitWindow,
  onActualSize,
  onRotateCcw,
  onRotateCw,
  onReload,
  onOpenWithDefaultApp,
  onCopyPath,
  onRevealInFolder,
  onCloseTab,
}: ImageContextMenuProps) {
  const { t } = useTranslation('common');
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (e: globalThis.PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onBlur = () => onClose();
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [onClose]);

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      data-testid="image-context-menu"
      style={{ insetInlineStart: `${x}px`, top: `${y}px` }}
      onPointerDown={(e) => e.stopPropagation()}
      className="ov-popover fixed z-50 flex min-w-52 flex-col rounded-lg p-1 text-xs"
    >
      <button
        type="button"
        role="menuitem"
        data-testid="image-ctx-copy-image"
        onClick={() => run(onCopyImage)}
        className="ov-menu-item justify-between gap-3"
      >
        <span className="flex items-center gap-2">
          <IconCopy size={13} className="shrink-0 text-[var(--ov-accent)]" />
          <span>{t('image_viewer.copy_image')}</span>
        </span>
        <kbd className="ov-kbd">Ctrl+C</kbd>
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="image-ctx-print"
        onClick={() => run(onPrint)}
        className="ov-menu-item justify-between gap-3"
      >
        <span className="flex items-center gap-2">
          <IconPrint size={13} className="shrink-0 text-[var(--ov-muted)]" />
          <span>{t('image_viewer.print_image')}</span>
        </span>
        <kbd className="ov-kbd">Ctrl+P</kbd>
      </button>

      <div className="my-1 border-t border-[var(--ov-border-subtle)]" />

      <button
        type="button"
        role="menuitem"
        data-testid="image-ctx-fit-window"
        onClick={() => run(onFitWindow)}
        className="ov-menu-item justify-between gap-3"
      >
        <span className="flex items-center gap-2">
          <IconFitPage size={13} className="shrink-0 text-[var(--ov-muted)]" />
          <span>{t('image_viewer.fit_window')}</span>
        </span>
        <kbd className="ov-kbd">F</kbd>
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="image-ctx-actual-size"
        onClick={() => run(onActualSize)}
        className="ov-menu-item justify-between gap-3"
      >
        <span className="flex items-center gap-2">
          <span className="inline-flex w-[13px] justify-center font-mono text-[10px] text-[var(--ov-muted)]">
            1:1
          </span>
          <span>{t('image_viewer.actual_size')}</span>
        </span>
        <kbd className="ov-kbd">1</kbd>
      </button>

      <div className="my-1 border-t border-[var(--ov-border-subtle)]" />

      <button
        type="button"
        role="menuitem"
        data-testid="image-ctx-rotate-ccw"
        onClick={() => run(onRotateCcw)}
        className="ov-menu-item justify-between gap-3"
      >
        <span className="flex items-center gap-2">
          <IconRotateCcw size={13} className="shrink-0 text-[var(--ov-muted)]" />
          <span>{t('image_viewer.rotate_ccw')}</span>
        </span>
        <kbd className="ov-kbd">Shift+R</kbd>
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="image-ctx-rotate-cw"
        onClick={() => run(onRotateCw)}
        className="ov-menu-item justify-between gap-3"
      >
        <span className="flex items-center gap-2">
          <IconRotateCw size={13} className="shrink-0 text-[var(--ov-muted)]" />
          <span>{t('image_viewer.rotate_cw')}</span>
        </span>
        <kbd className="ov-kbd">R</kbd>
      </button>

      <div className="my-1 border-t border-[var(--ov-border-subtle)]" />

      <FileContextMenuActions
        onReload={onReload}
        onRevealInFolder={onRevealInFolder}
        onOpenWithDefaultApp={onOpenWithDefaultApp}
        onCopyPath={onCopyPath}
        onCloseTab={onCloseTab}
        onAfterAction={onClose}
        testIds={{
          reload: 'image-ctx-reload',
          reveal: 'image-ctx-reveal-folder',
          openDefault: 'image-ctx-open-default-app',
          copyPath: 'image-ctx-copy-path',
          closeTab: 'image-ctx-close-tab',
        }}
      />
    </div>
  );
}
