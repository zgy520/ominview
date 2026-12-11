import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import type { EpubBookInfo, EpubChapterContent, EpubLayoutMode } from '../../types/engine';
import { printReaderArticle } from '../../utils/readerPrint';
import {
  IconChevronLeft,
  IconChevronRight,
  IconInfo,
  IconPrint,
  IconSearch,
  IconTypography,
} from '../Icons';
import { ViewerMenuControls } from '../ShellSlots';
import { formatPercent } from './epubFormat';
import { LINE_HEIGHTS, MARGIN_VALUES } from './epubPagination';
import { EpubTypographyPopover } from './EpubTypographyPopover';
import type { EpubLoadChapter } from './useEpubChapterLoader';
import type { EpubNavigationApi } from './useEpubNavigation';
import type { EpubViewState } from './useEpubViewState';

const LAYOUT_OPTIONS: { id: EpubLayoutMode; key: string }[] = [
  { id: 'scroll', key: 'epub_viewer.layout_scroll' },
  { id: 'single', key: 'epub_viewer.layout_single' },
  { id: 'spread', key: 'epub_viewer.layout_spread' },
];

interface EpubViewerMenuProps {
  view: EpubViewState;
  nav: EpubNavigationApi;
  book: EpubBookInfo | null;
  chapter: EpubChapterContent | null;
  spineIndex: number;
  isPaginated: boolean;
  isFixedLayout: boolean;
  pageIndicatorLabel: string;
  loadChapter: EpubLoadChapter;
  searchOpen: boolean;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onOpenProperties: () => void;
}

/** The reader's controls in the shell menu bar, including the appearance popover. */
export function EpubViewerMenu({
  view,
  nav,
  book,
  chapter,
  spineIndex,
  isPaginated,
  isFixedLayout,
  pageIndicatorLabel,
  loadChapter,
  searchOpen,
  setSearchOpen,
  searchInputRef,
  onOpenProperties,
}: EpubViewerMenuProps) {
  const { t, i18n } = useTranslation('common');
  const [typographyOpen, setTypographyOpen] = useState<boolean>(false);
  const typographyWrapRef = useRef<HTMLDivElement | null>(null);
  const {
    layout,
    writingMode,
    verticalStepMode,
    fontSize,
    setFontSize,
    lineHeightIdx,
    setLineHeightIdx,
    marginLevel,
    setMarginLevel,
    fontFamily,
    setFontFamily,
    styleMode,
    setStyleMode,
    textAlign,
    setTextAlign,
    hyphens,
    setHyphens,
    orphanTighten,
    setOrphanTighten,
    measureWidth,
    setMeasureWidth,
    paragraphSpacing,
    setParagraphSpacing,
    fontWeight,
    setFontWeight,
    codeLineNumbers,
    setCodeLineNumbers,
    footnoteDisplay,
    setFootnoteDisplay,
    splitOpen,
    setSplitOpen,
    setSplitSpineIndex,
    setSplitFragment,
    fxlZoom,
    setFxlZoom,
    stepFxlZoom,
    fxlSpreadEnabled,
    setFxlSpreadEnabled,
  } = view;
  const {
    history,
    handleGoBack,
    handleGoForward,
    stepPageOrChapter,
    stepVerticalLines,
    handleLayoutChange,
    handleVerticalStepModeChange,
    handleWritingModeChange,
  } = nav;

  // Dismiss Aa typography popover on outside click or Escape
  useEffect(() => {
    if (!typographyOpen) return;
    const onPointerDown = (e: globalThis.MouseEvent) => {
      const target = e.target as Node | null;
      if (typographyWrapRef.current && target && !typographyWrapRef.current.contains(target)) {
        setTypographyOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setTypographyOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onEsc, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onEsc, true);
    };
  }, [typographyOpen]);

  return (
    <ViewerMenuControls>
      <div className="ov-segmented">
        <button
          type="button"
          data-testid="epub-nav-back"
          disabled={!history.canGoBack}
          onClick={handleGoBack}
          aria-label={t('epub_viewer.nav_back')}
          title={t('epub_viewer.nav_back')}
          className="ov-seg-item"
        >
          <IconChevronLeft size={12} />
        </button>
        <button
          type="button"
          data-testid="epub-nav-forward"
          disabled={!history.canGoForward}
          onClick={handleGoForward}
          aria-label={t('epub_viewer.nav_forward')}
          title={t('epub_viewer.nav_forward')}
          className="ov-seg-item"
        >
          <IconChevronRight size={12} />
        </button>
      </div>

      <div className="ov-divider" />

      <button
        type="button"
        disabled={!chapter || chapter.prev_index === null}
        onClick={() =>
          chapter?.prev_index !== null && chapter && void loadChapter(chapter.prev_index, 0, null, 'start')
        }
        className="ov-btn-ghost"
      >
        {t('epub_viewer.prev_chapter')}
      </button>
      <button
        type="button"
        disabled={!chapter || chapter.next_index === null}
        onClick={() =>
          chapter?.next_index !== null && chapter && void loadChapter(chapter.next_index, 0, null, 'start')
        }
        className="ov-btn-ghost"
      >
        {t('epub_viewer.next_chapter')}
      </button>

      {(isPaginated || writingMode === 'vertical') && (
        <>
          <div className="ov-divider" />
          <div className="ov-segmented">
            <button type="button" onClick={() => stepPageOrChapter(-1)} className="ov-seg-item">
              {t('epub_viewer.prev_page')}
            </button>
            {isPaginated && (
              <span className="ov-num px-1.5 font-mono text-[11px] text-[var(--ov-muted)]">
                {pageIndicatorLabel}
              </span>
            )}
            <button type="button" onClick={() => stepPageOrChapter(1)} className="ov-seg-item">
              {t('epub_viewer.next_page')}
            </button>
          </div>
        </>
      )}

      {writingMode === 'vertical' && !isFixedLayout && (
        <>
          <div className="ov-segmented">
            <button
              type="button"
              data-testid="epub-prev-line-btn"
              onClick={() => stepVerticalLines(-1)}
              className="ov-seg-item"
            >
              {t('epub_viewer.prev_line')}
            </button>
            <button
              type="button"
              data-testid="epub-next-line-btn"
              onClick={() => stepVerticalLines(1)}
              className="ov-seg-item"
            >
              {t('epub_viewer.next_line')}
            </button>
          </div>
        </>
      )}

      <div className="ov-divider" />

      {isFixedLayout && (
        <>
          <div className="ov-segmented">
            <button
              type="button"
              data-testid="epub-fxl-zoom-out"
              aria-label={t('epub_viewer.fxl_zoom_out')}
              title={t('epub_viewer.fxl_zoom_out')}
              onClick={() => stepFxlZoom(-1)}
              className="ov-seg-item"
            >
              −
            </button>
            <button
              type="button"
              data-testid="epub-fxl-zoom-fit"
              aria-label={t('epub_viewer.fxl_zoom_fit')}
              title={t('epub_viewer.fxl_zoom_fit')}
              onClick={() => setFxlZoom('fit')}
              className={`ov-seg-item font-mono text-[10px] ${
                fxlZoom === 'fit' ? 'ov-seg-item-active' : ''
              }`}
            >
              {fxlZoom === 'fit'
                ? t('epub_viewer.fxl_zoom_fit_short')
                : formatPercent(i18n.language, fxlZoom * 100)}
            </button>
            <button
              type="button"
              data-testid="epub-fxl-zoom-in"
              aria-label={t('epub_viewer.fxl_zoom_in')}
              title={t('epub_viewer.fxl_zoom_in')}
              onClick={() => stepFxlZoom(1)}
              className="ov-seg-item"
            >
              +
            </button>
          </div>
          <button
            type="button"
            data-testid="epub-fxl-spread-btn"
            onClick={() => setFxlSpreadEnabled((s) => !s)}
            className={`ov-btn-ghost ${fxlSpreadEnabled ? 'ov-btn-ghost-active' : ''}`}
          >
            {t('epub_viewer.fxl_spread_toggle')}
          </button>
        </>
      )}

      {!isFixedLayout && (
        <div className="ov-segmented">
          {LAYOUT_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => handleLayoutChange(opt.id)}
              className={`ov-seg-item ${layout === opt.id ? 'ov-seg-item-active' : ''}`}
            >
              {t(opt.key)}
            </button>
          ))}
        </div>
      )}

      {writingMode === 'vertical' && (
        <>
          {!isFixedLayout && (
            <div className="ov-segmented">
              <button
                type="button"
                data-testid="epub-vertical-step-page"
                onClick={() => handleVerticalStepModeChange('page')}
                className={`ov-seg-item ${verticalStepMode === 'page' ? 'ov-seg-item-active' : ''}`}
              >
                {t('epub_viewer.step_by_page')}
              </button>
              <button
                type="button"
                data-testid="epub-vertical-step-line"
                onClick={() => handleVerticalStepModeChange('line')}
                className={`ov-seg-item ${verticalStepMode === 'line' ? 'ov-seg-item-active' : ''}`}
              >
                {t('epub_viewer.step_by_line')}
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => handleWritingModeChange('horizontal')}
            className="ov-btn-ghost ov-btn-ghost-active"
          >
            {t('epub_viewer.writing_vertical')}
          </button>
        </>
      )}

      <div className="ov-divider" />

      <button
        type="button"
        data-testid="epub-search-btn"
        onClick={() => {
          setSearchOpen((o) => {
            const next = !o;
            if (next) {
              window.setTimeout(() => {
                searchInputRef.current?.focus();
              }, 0);
            }
            return next;
          });
        }}
        aria-label={t('epub_viewer.search_toggle')}
        title={t('epub_viewer.search_toggle')}
        className={`ov-btn-ghost ${searchOpen ? 'ov-btn-ghost-active' : ''}`}
      >
        <IconSearch size={13} />
      </button>

      <div ref={typographyWrapRef} className="relative">
        <button
          type="button"
          aria-label={t('epub_viewer.typography_toggle')}
          onClick={() => setTypographyOpen((o) => !o)}
          className={`ov-btn-ghost ${typographyOpen ? 'ov-btn-ghost-active' : ''}`}
        >
          <IconTypography size={13} />
          <span>{t('epub_viewer.typography_toggle')}</span>
        </button>

        {typographyOpen && (
          <EpubTypographyPopover
            fontSize={fontSize}
            lineHeightIdx={lineHeightIdx}
            marginLevel={marginLevel}
            fontFamily={fontFamily}
            styleMode={styleMode}
            textAlign={textAlign}
            hyphens={hyphens}
            orphanTighten={orphanTighten}
            measureWidth={measureWidth}
            paragraphSpacing={paragraphSpacing}
            fontWeight={fontWeight}
            codeLineNumbers={codeLineNumbers}
            footnoteDisplay={footnoteDisplay}
            writingMode={writingMode}
            verticalStepMode={verticalStepMode}
            onChangeFontSize={setFontSize}
            onCycleLineHeight={() => setLineHeightIdx((i) => (i + 1) % LINE_HEIGHTS.length)}
            onCycleMargin={() => setMarginLevel((m) => (m + 1) % MARGIN_VALUES.length)}
            onChangeFontFamily={setFontFamily}
            onChangeStyleMode={setStyleMode}
            onChangeTextAlign={setTextAlign}
            onToggleHyphens={() => setHyphens((h) => !h)}
            onToggleOrphanTighten={() => setOrphanTighten((v) => !v)}
            onChangeMeasureWidth={setMeasureWidth}
            onChangeParagraphSpacing={setParagraphSpacing}
            onChangeFontWeight={setFontWeight}
            onToggleCodeLineNumbers={() => setCodeLineNumbers((v) => !v)}
            onChangeFootnoteDisplay={isFixedLayout ? undefined : setFootnoteDisplay}
            onChangeWritingMode={handleWritingModeChange}
            onChangeVerticalStepMode={handleVerticalStepModeChange}
          />
        )}
      </div>

      {!isFixedLayout && book && book.spine_count > 0 && (
        <button
          type="button"
          data-testid="epub-split-toggle-btn"
          onClick={() => {
            setSplitOpen((prev) => {
              if (!prev) {
                setSplitSpineIndex(spineIndex);
                setSplitFragment(null);
              }
              return !prev;
            });
          }}
          className={`ov-btn-ghost ${splitOpen ? 'ov-btn-ghost-active' : ''}`}
        >
          {t('epub_viewer.split_toggle')}
        </button>
      )}

      <button
        type="button"
        data-testid="epub-print-btn"
        disabled={!chapter}
        onClick={() => printReaderArticle('epub')}
        aria-label={t('epub_viewer.print')}
        title={t('epub_viewer.print')}
        className="ov-btn-ghost"
      >
        <IconPrint size={13} />
      </button>

      <button
        type="button"
        data-testid="epub-properties-btn"
        disabled={!book}
        onClick={onOpenProperties}
        aria-label={t('epub_viewer.properties_title')}
        title={t('epub_viewer.properties_title')}
        className="ov-btn-ghost"
      >
        <IconInfo size={13} />
      </button>
    </ViewerMenuControls>
  );
}
