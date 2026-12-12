import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconChevronLeft,
  IconChevronRight,
  IconCursorText,
  IconHand,
  IconInfo,
  IconPresentation,
  IconReadingGuide,
  IconRotateCcw,
  IconRotateCw,
  IconSearch,
  IconSidebar,
  IconSplitPane,
} from '../Icons';
import { ViewerMenuControls, ViewerStatusItems } from '../ShellSlots';
import { ZOOM_PRESETS, stepPdfZoom, type PdfRotation } from './pdfGeometry';
import type {
  PdfFitMode,
  PdfInteractionMode,
  PdfLayoutMode,
  PdfPaperToneMode,
  PdfSidebarMode,
} from '../../types/pdf';

const LAYOUT_BUTTONS: { id: PdfLayoutMode; key: string }[] = [
  { id: 'continuous', key: 'pdf_viewer.layout_continuous' },
  { id: 'continuous_spread', key: 'pdf_viewer.layout_continuous_spread' },
  { id: 'single', key: 'pdf_viewer.layout_single' },
  { id: 'spread', key: 'pdf_viewer.layout_spread' },
];

export interface PdfViewerControlsProps {
  sidebar: PdfSidebarMode;
  onToggleSidebar: () => void;
  interactionMode: PdfInteractionMode;
  onSetInteractionMode: (mode: PdfInteractionMode) => void;
  zoom: number;
  zoomLabelRef?: React.Ref<HTMLSpanElement>;
  fitMode: PdfFitMode;
  onApplyZoom: (nextZoom: number) => void;
  onFitWidth: () => void;
  onFitPage: () => void;
  layout: PdfLayoutMode;
  isSpreadLayout: boolean;
  onSetLayout: (layout: PdfLayoutMode) => void;
  coverPage: boolean;
  onToggleCoverPage: () => void;
  paperTone: PdfPaperToneMode;
  onSetPaperTone: (updater: (cur: PdfPaperToneMode) => PdfPaperToneMode) => void;
  trimMargins: boolean;
  onToggleTrimMargins: () => void;
  searchOpen: boolean;
  onToggleSearch: () => void;
  canGoBack: boolean;
  canGoForward: boolean;
  onGoBack: () => void;
  onGoForward: () => void;
  onRotateBy: (deltaDeg: number) => void;
  splitOpen: boolean;
  onToggleSplit: () => void;
  readingGuideOpen: boolean;
  onToggleReadingGuide: () => void;
  readingGuideBandPx: number;
  onCycleReadingGuideBand: () => void;
  onOpenPresentation: () => void;
  zenMode: boolean;
  onToggleZenMode: () => void;
  printing: boolean;
  onPrintPdf: () => void;
  onOpenProperties: () => void;
  currentPage: number;
  pageCount: number;
  currentPageLabel: string | undefined;
  hasDistinctLabel: boolean;
  canStepPrev: boolean;
  canStepNext: boolean;
  onStepPage: (direction: -1 | 1) => void;
  onToggleGoto: () => void;
  onOpenOutline: () => void;
  onResetRotation: () => void;
  activeChapterTitle: string | null;
  rotation: PdfRotation;
}

export function PdfViewerControls({
  sidebar,
  onToggleSidebar,
  interactionMode,
  onSetInteractionMode,
  zoom,
  zoomLabelRef,
  fitMode,
  onApplyZoom,
  onFitWidth,
  onFitPage,
  layout,
  isSpreadLayout,
  onSetLayout,
  coverPage,
  onToggleCoverPage,
  paperTone,
  onSetPaperTone,
  trimMargins,
  onToggleTrimMargins,
  searchOpen,
  onToggleSearch,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onRotateBy,
  splitOpen,
  onToggleSplit,
  readingGuideOpen,
  onToggleReadingGuide,
  readingGuideBandPx,
  onCycleReadingGuideBand,
  onOpenPresentation,
  zenMode,
  onToggleZenMode,
  printing,
  onPrintPdf,
  onOpenProperties,
  currentPage,
  pageCount,
  currentPageLabel,
  hasDistinctLabel,
  canStepPrev,
  canStepNext,
  onStepPage,
  onToggleGoto,
  onOpenOutline,
  onResetRotation,
  activeChapterTitle,
  rotation,
}: PdfViewerControlsProps) {
  const { t, i18n } = useTranslation('common');
  const [openToolbarMenu, setOpenToolbarMenu] = useState<'none' | 'zoom' | 'view' | 'more'>(
    'none',
  );
  const zoomMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const viewMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const moreToolsWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (openToolbarMenu === 'none') return;
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return;
      const inZoom = zoomMenuWrapRef.current?.contains(e.target) ?? false;
      const inView = viewMenuWrapRef.current?.contains(e.target) ?? false;
      const inMore = moreToolsWrapRef.current?.contains(e.target) ?? false;
      if (!inZoom && !inView && !inMore) {
        setOpenToolbarMenu('none');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // A modal (presentation, properties) above the toolbar owns Escape.
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpenToolbarMenu('none');
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [openToolbarMenu]);

  return (
    <>
      {/* Document-Specific Menu Bar Controls (Always-Compact 5-Group Top Bar) */}
      <ViewerMenuControls>
        {/* 1. Sidebar Toggle */}
        <button
          type="button"
          data-testid="pdf-sidebar-toggle"
          title={`${
            sidebar === 'none'
              ? t('pdf_viewer.sidebar_show')
              : t('pdf_viewer.sidebar_none')
          } (Ctrl+B)`}
          aria-label={
            sidebar === 'none'
              ? t('pdf_viewer.sidebar_show')
              : t('pdf_viewer.sidebar_none')
          }
          onClick={onToggleSidebar}
          className={`ov-btn-ghost shrink-0 ${sidebar !== 'none' ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconSidebar size={13} />
        </button>

        <div className="ov-divider shrink-0" />

        {/* 2. Zoom Stepper + Unified Fit/Preset Popover */}
        <div ref={zoomMenuWrapRef} className="relative shrink-0">
          <div className="ov-segmented">
            <button
              type="button"
              aria-label={t('pdf_viewer.zoom_out')}
              title={`${t('pdf_viewer.zoom_out')} (Ctrl+-)`}
              onClick={() => onApplyZoom(stepPdfZoom(zoom, -1))}
              className="ov-seg-item"
            >
              -
            </button>
            <button
              type="button"
              data-testid="pdf-zoom-trigger"
              aria-label={t('pdf_viewer.zoom_presets')}
              aria-expanded={openToolbarMenu === 'zoom'}
              onClick={() =>
                setOpenToolbarMenu((cur) => (cur === 'zoom' ? 'none' : 'zoom'))
              }
              className="ov-seg-item ov-num min-w-14 justify-center gap-0.5 font-mono text-[11px]"
            >
              <span ref={zoomLabelRef}>{t('pdf_viewer.zoom_percent', { zoom: Math.round(zoom * 100) })}</span>
              <span aria-hidden="true" className="text-[9px] text-[var(--ov-fg)] opacity-70">
                ▾
              </span>
            </button>
            <button
              type="button"
              aria-label={t('pdf_viewer.zoom_in')}
              title={`${t('pdf_viewer.zoom_in')} (Ctrl++)`}
              onClick={() => onApplyZoom(stepPdfZoom(zoom, 1))}
              className="ov-seg-item"
            >
              +
            </button>
          </div>
          {openToolbarMenu === 'zoom' && (
            <div
              data-testid="pdf-zoom-menu"
              role="menu"
              className="absolute end-0 top-full z-40 mt-1 flex w-48 flex-col gap-0.5 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-bg)] p-1 text-xs shadow-xl"
            >
              <button
                type="button"
                data-testid="pdf-fit-width-btn"
                onClick={() => {
                  onFitWidth();
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  fitMode === 'fit_width'
                    ? 'font-medium text-[var(--ov-fg)]'
                    : 'text-[var(--ov-muted)]'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <span>{t('pdf_viewer.fit_width')}</span>
                  {fitMode === 'fit_width' && <span aria-hidden="true">✓</span>}
                </span>
                <kbd className="ov-kbd">Ctrl+1</kbd>
              </button>
              <button
                type="button"
                data-testid="pdf-fit-page-btn"
                onClick={() => {
                  onFitPage();
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  fitMode === 'fit_page'
                    ? 'font-medium text-[var(--ov-fg)]'
                    : 'text-[var(--ov-muted)]'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <span>{t('pdf_viewer.fit_page')}</span>
                  {fitMode === 'fit_page' && <span aria-hidden="true">✓</span>}
                </span>
                <kbd className="ov-kbd">Ctrl+2</kbd>
              </button>
              <button
                type="button"
                data-testid="pdf-actual-size-btn"
                onClick={() => {
                  onApplyZoom(1.0);
                  setOpenToolbarMenu('none');
                }}
                className="flex items-center justify-between rounded px-2 py-1.5 text-start text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]"
              >
                <span>{t('pdf_viewer.actual_size')}</span>
                <kbd className="ov-kbd">Ctrl+0</kbd>
              </button>
              <div className="my-0.5 h-px bg-[var(--ov-border-subtle)]" />
              <div className="grid grid-cols-3 gap-0.5 p-0.5">
                {ZOOM_PRESETS.filter((preset) => Math.abs(preset - 1.0) >= 0.005).map((preset) => {
                  const pct = Math.round(preset * 100);
                  const active = fitMode === 'custom' && Math.abs(preset - zoom) < 0.005;
                  return (
                    <button
                      key={preset}
                      type="button"
                      data-testid={`pdf-zoom-preset-${pct}`}
                      onClick={() => {
                        onApplyZoom(preset);
                        setOpenToolbarMenu('none');
                      }}
                      className={`ov-num rounded px-1.5 py-1 text-center font-mono text-[11px] transition-colors ${
                        active
                          ? 'bg-[var(--ov-surface)] font-semibold text-[var(--ov-fg)]'
                          : 'text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]'
                      }`}
                    >
                      {t('pdf_viewer.zoom_percent', { zoom: pct })}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="ov-divider shrink-0" />

        {/* 3. View & Layout Popover (4 Layouts, Cover Page, Direct 3-Way Paper Tone, Margin Trim) */}
        <div ref={viewMenuWrapRef} className="relative shrink-0">
          <button
            type="button"
            data-testid="pdf-view-menu-btn"
            aria-expanded={openToolbarMenu === 'view'}
            onClick={() =>
              setOpenToolbarMenu((cur) => (cur === 'view' ? 'none' : 'view'))
            }
            className={`ov-btn-ghost gap-1 ${
              openToolbarMenu === 'view' || trimMargins ? 'ov-btn-ghost-active' : ''
            }`}
          >
            <span>{t('pdf_viewer.view_menu')}</span>
            <span aria-hidden="true" className="text-[9px] text-[var(--ov-muted)]">
              ▾
            </span>
          </button>
          {openToolbarMenu === 'view' && (
            <div
              data-testid="pdf-view-menu"
              role="menu"
              className="absolute end-0 top-full z-40 mt-1 flex w-56 flex-col gap-0.5 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-bg)] p-1.5 text-xs shadow-xl"
            >
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--ov-muted)]">
                {t('pdf_viewer.section_layout')}
              </div>
              {LAYOUT_BUTTONS.map((btn) => {
                const active = layout === btn.id;
                return (
                  <button
                    key={btn.id}
                    type="button"
                    data-testid={`pdf-layout-${btn.id}`}
                    onClick={() => {
                      onSetLayout(btn.id);
                      setOpenToolbarMenu('none');
                    }}
                    className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                      active
                        ? 'bg-[var(--ov-surface)] font-medium text-[var(--ov-fg)]'
                        : 'text-[var(--ov-muted)]'
                    }`}
                  >
                    <span>{t(btn.key)}</span>
                    {active && <span aria-hidden="true">✓</span>}
                  </button>
                );
              })}
              {isSpreadLayout && (
                <button
                  type="button"
                  data-testid="pdf-cover-page-toggle"
                  onClick={onToggleCoverPage}
                  className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                    coverPage ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                  }`}
                >
                  <span>{t('pdf_viewer.cover_page')}</span>
                  {coverPage && <span aria-hidden="true">✓</span>}
                </button>
              )}

              <div className="my-1 h-px bg-[var(--ov-border-subtle)]" />
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--ov-muted)]">
                {t('pdf_viewer.section_appearance')}
              </div>
              <div
                role="group"
                aria-label={t('pdf_viewer.tone_tooltip')}
                className="grid grid-cols-3 gap-0.5 rounded-md border border-[var(--ov-border-subtle)] bg-[var(--ov-surface)] p-0.5"
              >
                {(['theme', 'original', 'dark_soft'] as const).map((tone) => {
                  const active = paperTone === tone;
                  const key =
                    tone === 'theme'
                      ? 'pdf_viewer.tone_theme'
                      : tone === 'original'
                        ? 'pdf_viewer.tone_original'
                        : 'pdf_viewer.tone_dark_soft';
                  return (
                    <button
                      key={tone}
                      type="button"
                      data-testid={`pdf-paper-tone-${tone}`}
                      title={t(key)}
                      onClick={() => onSetPaperTone(() => tone)}
                      className={`min-w-0 truncate rounded px-1.5 py-1 text-center text-[11px] transition-colors ${
                        active
                          ? 'bg-[var(--ov-bg)] font-medium text-[var(--ov-fg)] shadow-xs'
                          : 'text-[var(--ov-muted)] hover:text-[var(--ov-fg)]'
                      }`}
                    >
                      {t(key)}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                data-testid="pdf-trim-margins-btn"
                title={t('pdf_viewer.trim_margins_tooltip')}
                onClick={onToggleTrimMargins}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  trimMargins ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                }`}
              >
                <span>{t('pdf_viewer.trim_margins')}</span>
                {trimMargins && <span aria-hidden="true">✓</span>}
              </button>
            </div>
          )}
        </div>

        {/* 5. Search Icon Button (Ctrl+F) */}
        <button
          type="button"
          data-testid="pdf-search-toggle"
          title={`${t('pdf_viewer.search_toggle')} (Ctrl+F)`}
          aria-label={t('pdf_viewer.search_toggle')}
          onClick={() => {
            setOpenToolbarMenu('none');
            onToggleSearch();
          }}
          className={`ov-btn-ghost shrink-0 ${searchOpen ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconSearch size={13} />
        </button>

        {/* 6. More Tools Popover (Rotate, History, Split, Reading Guide, Presentation, Properties) */}
        <div ref={moreToolsWrapRef} className="relative shrink-0">
          <button
            type="button"
            data-testid="pdf-more-tools-btn"
            title={t('pdf_viewer.more_tools')}
            aria-label={t('pdf_viewer.more_tools')}
            aria-expanded={openToolbarMenu === 'more'}
            onClick={() =>
              setOpenToolbarMenu((cur) => (cur === 'more' ? 'none' : 'more'))
            }
            className={`ov-btn-ghost ${
              openToolbarMenu === 'more' || splitOpen || readingGuideOpen
                ? 'ov-btn-ghost-active'
                : ''
            }`}
          >
            ⋯
          </button>
          {openToolbarMenu === 'more' && (
            <div
              data-testid="pdf-more-tools-menu"
              role="menu"
              className="absolute end-0 top-full z-40 mt-1 flex w-60 flex-col gap-0.5 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-bg)] p-1.5 text-xs shadow-xl"
            >
              {/* Quick icon row: Back / Forward / Rotate CCW / Rotate CW */}
              <div className="flex items-center gap-1 px-0.5 pb-1">
                <button
                  type="button"
                  data-testid="pdf-nav-back"
                  title={t('pdf_viewer.nav_back')}
                  aria-label={t('pdf_viewer.nav_back')}
                  disabled={!canGoBack}
                  onClick={() => {
                    onGoBack();
                    setOpenToolbarMenu('none');
                  }}
                  className="ov-btn-ghost flex-1 justify-center disabled:opacity-35"
                >
                  <IconChevronLeft size={13} />
                </button>
                <button
                  type="button"
                  data-testid="pdf-nav-forward"
                  title={t('pdf_viewer.nav_forward')}
                  aria-label={t('pdf_viewer.nav_forward')}
                  disabled={!canGoForward}
                  onClick={() => {
                    onGoForward();
                    setOpenToolbarMenu('none');
                  }}
                  className="ov-btn-ghost flex-1 justify-center disabled:opacity-35"
                >
                  <IconChevronRight size={13} />
                </button>
                <div className="ov-divider" />
                <button
                  type="button"
                  data-testid="pdf-rotate-ccw"
                  title={`${t('pdf_viewer.rotate_ccw')} ([)`}
                  aria-label={t('pdf_viewer.rotate_ccw')}
                  onClick={() => onRotateBy(-90)}
                  className="ov-btn-ghost flex-1 justify-center"
                >
                  <IconRotateCcw size={13} />
                </button>
                <button
                  type="button"
                  data-testid="pdf-rotate-cw"
                  title={`${t('pdf_viewer.rotate_cw')} (])`}
                  aria-label={t('pdf_viewer.rotate_cw')}
                  onClick={() => onRotateBy(90)}
                  className="ov-btn-ghost flex-1 justify-center"
                >
                  <IconRotateCw size={13} />
                </button>
              </div>

              <div className="my-0.5 h-px bg-[var(--ov-border-subtle)]" />

              <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--ov-muted)]">
                {t('pdf_viewer.section_tool')}
              </div>
              <button
                type="button"
                data-testid="pdf-tool-select"
                onClick={() => {
                  onSetInteractionMode('select');
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  interactionMode === 'select'
                    ? 'font-medium text-[var(--ov-fg)]'
                    : 'text-[var(--ov-muted)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <IconCursorText size={13} />
                  <span className="truncate">{t('pdf_viewer.tool_select')}</span>
                </span>
                {interactionMode === 'select' && <span aria-hidden="true">✓</span>}
              </button>
              <button
                type="button"
                data-testid="pdf-tool-hand"
                onClick={() => {
                  onSetInteractionMode('hand');
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  interactionMode === 'hand'
                    ? 'font-medium text-[var(--ov-fg)]'
                    : 'text-[var(--ov-muted)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <IconHand size={13} />
                  <span className="truncate">{t('pdf_viewer.tool_hand')}</span>
                </span>
                {interactionMode === 'hand' && <span aria-hidden="true">✓</span>}
              </button>

              <div className="my-0.5 h-px bg-[var(--ov-border-subtle)]" />

              <button
                type="button"
                data-testid="pdf-split-toggle"
                onClick={() => {
                  onToggleSplit();
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  splitOpen ? 'font-medium text-[var(--ov-fg)]' : 'text-[var(--ov-muted)]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <IconSplitPane size={13} />
                  <span>{t('pdf_viewer.split_pane_title')}</span>
                </span>
                {splitOpen && <span aria-hidden="true">✓</span>}
              </button>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="pdf-reading-guide-toggle"
                  onClick={onToggleReadingGuide}
                  className={`flex flex-1 items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                    readingGuideOpen
                      ? 'font-medium text-[var(--ov-fg)]'
                      : 'text-[var(--ov-muted)]'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <IconReadingGuide size={13} />
                    <span className="truncate">{t('pdf_viewer.reading_guide_tooltip')}</span>
                  </span>
                  <kbd className="ov-kbd">G</kbd>
                </button>
                {readingGuideOpen && (
                  <button
                    type="button"
                    data-testid="pdf-reading-guide-size"
                    title={t('pdf_viewer.reading_guide_size_tooltip')}
                    onClick={onCycleReadingGuideBand}
                    className="ov-btn-ghost ov-num shrink-0 px-1.5 font-mono text-[10px]"
                  >
                    {readingGuideBandPx}px
                  </button>
                )}
              </div>

              <button
                type="button"
                data-testid="pdf-presentation-btn"
                onClick={() => {
                  onOpenPresentation();
                  setOpenToolbarMenu('none');
                }}
                className="flex items-center justify-between rounded px-2 py-1.5 text-start text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]"
              >
                <span className="flex items-center gap-2">
                  <IconPresentation size={13} />
                  <span>{t('pdf_viewer.presentation_mode')}</span>
                </span>
                <kbd className="ov-kbd">F5</kbd>
              </button>

              <button
                type="button"
                data-testid="pdf-zen-btn"
                onClick={() => {
                  onToggleZenMode();
                  setOpenToolbarMenu('none');
                }}
                className={`flex items-center justify-between rounded px-2 py-1.5 text-start hover:bg-[var(--ov-surface-hover)] ${
                  zenMode
                    ? 'font-medium text-[var(--ov-fg)]'
                    : 'text-[var(--ov-muted)] hover:text-[var(--ov-fg)]'
                }`}
              >
                <span>{t('pdf_viewer.zen_mode')}</span>
                <kbd className="ov-kbd">F11</kbd>
              </button>

              <div className="my-0.5 h-px bg-[var(--ov-border-subtle)]" />

              <button
                type="button"
                data-testid="pdf-print-btn"
                disabled={printing}
                onClick={() => {
                  setOpenToolbarMenu('none');
                  onPrintPdf();
                }}
                className="flex items-center justify-between rounded px-2 py-1.5 text-start text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)] disabled:opacity-45"
              >
                <span>{t('pdf_viewer.print_doc')}</span>
                <kbd className="ov-kbd">Ctrl+P</kbd>
              </button>

              <button
                type="button"
                data-testid="pdf-properties-btn"
                onClick={() => {
                  onOpenProperties();
                  setOpenToolbarMenu('none');
                }}
                className="flex items-center gap-2 rounded px-2 py-1.5 text-start text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]"
              >
                <IconInfo size={13} />
                <span>{t('pdf_viewer.properties_title')}</span>
              </button>
            </div>
          )}
        </div>
      </ViewerMenuControls>

      {/* Document-Specific Bottom Status Items (Compact Pager ‹ Page X / Y › + Active Badges) */}
      <ViewerStatusItems>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            data-testid="pdf-prev-page-btn"
            title={t('pdf_viewer.prev_page')}
            aria-label={t('pdf_viewer.prev_page')}
            disabled={!canStepPrev}
            onClick={() => onStepPage(-1)}
            className="rounded p-0.5 text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)] disabled:opacity-35"
          >
            <IconChevronLeft size={12} />
          </button>
          <button
            type="button"
            data-testid="pdf-page-jump-trigger"
            title={t('pdf_viewer.goto_page_title')}
            onClick={onToggleGoto}
            className="ov-num rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors hover:bg-[var(--ov-surface-hover)]"
          >
            {hasDistinctLabel
              ? `${currentPageLabel} · ${t('pdf_viewer.page_counter', {
                  current: new Intl.NumberFormat(i18n.language).format(currentPage + 1),
                  total: new Intl.NumberFormat(i18n.language).format(pageCount),
                })}`
              : t('pdf_viewer.page_counter', {
                  current: new Intl.NumberFormat(i18n.language).format(currentPage + 1),
                  total: new Intl.NumberFormat(i18n.language).format(pageCount),
                })}
          </button>
          <button
            type="button"
            data-testid="pdf-next-page-btn"
            title={t('pdf_viewer.next_page')}
            aria-label={t('pdf_viewer.next_page')}
            disabled={!canStepNext}
            onClick={() => onStepPage(1)}
            className="rounded p-0.5 text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)] disabled:opacity-35"
          >
            <IconChevronRight size={12} />
          </button>
        </div>
        {activeChapterTitle && (
          <button
            type="button"
            data-testid="pdf-chapter-breadcrumb"
            title={activeChapterTitle}
            onClick={onOpenOutline}
            className="max-w-44 truncate rounded px-1 py-0.5 text-start text-[11px] text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]"
          >
            {activeChapterTitle}
          </button>
        )}
        {trimMargins && (
          <button
            type="button"
            data-testid="pdf-trim-badge"
            title={t('pdf_viewer.trim_margins_tooltip')}
            onClick={onToggleTrimMargins}
            className="rounded px-1 py-0.5 font-mono text-[11px] text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]"
          >
            {t('pdf_viewer.trim_margins')}
          </button>
        )}
        {rotation !== 0 && (
          <button
            type="button"
            data-testid="pdf-rotation-badge"
            title={t('pdf_viewer.reset_rotation_tooltip')}
            onClick={onResetRotation}
            className="ov-num rounded px-1 py-0.5 font-mono text-[11px] text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]"
          >
            {t('pdf_viewer.rotation_deg', { deg: rotation })}
          </button>
        )}
      </ViewerStatusItems>
    </>
  );
}
