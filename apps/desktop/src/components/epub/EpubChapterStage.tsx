import type {
  CSSProperties,
  MouseEvent,
  RefObject,
  SyntheticEvent,
  WheelEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { rewriteEpubResourceUrls } from '../../services/engineClient';
import type { EpubChapterContent } from '../../types/engine';
import {
  COLUMN_GAP,
  computeFontStack,
  computeMeasureMaxWidth,
  computePaginatedColumnHeight,
} from './epubPagination';
import { wrapEpubChapterHtml } from './epubRoot';
import type { EpubLoadChapter, EpubLoadError } from './useEpubChapterLoader';
import type { EpubContentHandlers } from './useEpubContentInteractions';
import type { EpubViewState } from './useEpubViewState';

interface EpubChapterStageProps {
  docId: number;
  view: EpubViewState;
  stageRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  chapter: EpubChapterContent | null;
  bookLanguage: string | undefined;
  loadError: EpubLoadError | null;
  processedHtml: string;
  fxlPartnerChapter: EpubChapterContent | null;
  isFixedLayout: boolean;
  isPaginated: boolean;
  hidePaginatedScrollbar: boolean;
  stageSize: { w: number; h: number };
  trackWidth: number | null;
  contentHandlers: EpubContentHandlers;
  onStageClick: (e: MouseEvent<HTMLDivElement>) => void;
  onStageScroll: () => void;
  onStageWheel: (e: WheelEvent<HTMLDivElement>) => void;
  onStageLoad: (e: SyntheticEvent<HTMLDivElement>) => void;
  loadChapter: EpubLoadChapter;
}

type ArticleStyle = CSSProperties & Record<string, string | number | undefined>;

/**
 * The reading stage: the scroll container and the chapter article for each layout (fixed
 * layout with optional spread, horizontal or vertical pages, continuous scroll).
 */
export function EpubChapterStage({
  docId,
  view,
  stageRef,
  contentRef,
  chapter,
  bookLanguage,
  loadError,
  processedHtml,
  fxlPartnerChapter,
  isFixedLayout,
  isPaginated,
  hidePaginatedScrollbar,
  stageSize,
  trackWidth,
  contentHandlers,
  onStageClick,
  onStageScroll,
  onStageWheel,
  onStageLoad,
  loadChapter,
}: EpubChapterStageProps) {
  const { t } = useTranslation('common');
  const {
    layout,
    writingMode,
    verticalStepMode,
    fontSize,
    lineHeight,
    padPx,
    fontFamily,
    styleMode,
    textAlign,
    hyphens,
    measureWidth,
    paragraphSpacing,
    fontWeight,
    footnoteDisplay,
    textDirection,
    fxlZoom,
    fxlSpreadEnabled,
  } = view;
  const lang = bookLanguage || undefined;
  const paginatedColumnHeight = computePaginatedColumnHeight(stageSize.h, fontSize, lineHeight);
  const fontStack = computeFontStack(fontFamily);
  const publisherClass = styleMode === 'publisher' ? 'ov-epub-publisher' : '';
  // Reader settings consumed by the `ov-epub-reader` layer (index.css) on reflowable articles.
  const readerTextAttrs: Record<`data-${string}`, string | undefined> = {
    'data-ov-reflow': '',
    'data-ov-font': fontStack ? 'override' : undefined,
    'data-ov-footnotes': footnoteDisplay,
    'data-ov-align': textAlign,
    'data-ov-hyphens': hyphens ? 'auto' : 'manual',
    'data-ov-measure': measureWidth,
    'data-ov-spacing': paragraphSpacing,
    'data-ov-weight': fontWeight,
  };
  const readerTextStyle: ArticleStyle = {
    fontSize: `${fontSize}px`,
    lineHeight: `${lineHeight}`,
    fontFamily: fontStack,
    '--ov-epub-fs': `${fontSize}px`,
    '--ov-epub-lh': `${lineHeight}`,
    ...(fontStack ? { '--ov-epub-font': fontStack } : {}),
  };
  // Right-to-left text in horizontal layouts; page order stays left-to-right for now.
  const contentDir = writingMode === 'horizontal' && textDirection === 'rtl' ? 'rtl' : undefined;
  const isLargeChapterScroll = !isPaginated && (chapter?.html.length ?? 0) >= 350_000;
  const { onClick, onMouseOver, onMouseOut, onContextMenu } = contentHandlers;

  function renderFixedLayout(current: EpubChapterContent) {
    if (!current.fixed_viewport) {
      return (
        <article
          ref={contentRef}
          data-testid="epub-chapter-article"
          data-ov-print-root=""
          lang={lang}
          onClick={onClick}
          onContextMenu={onContextMenu}
          className={`ov-epub-content ov-epub-fixed-layout ${publisherClass} mx-auto flex min-h-full items-center-safe justify-center-safe p-4`}
          style={{ '--ov-page-h': `${Math.max(240, stageSize.h)}px` } as ArticleStyle}
          dangerouslySetInnerHTML={{ __html: processedHtml }}
        />
      );
    }
    const [vpW, vpH] = current.fixed_viewport;
    const partnerHtml =
      fxlSpreadEnabled && fxlPartnerChapter
        ? wrapEpubChapterHtml(
            rewriteEpubResourceUrls(fxlPartnerChapter.html, docId),
            fxlPartnerChapter.root,
          )
        : null;
    const hasPair = Boolean(partnerHtml && fxlPartnerChapter);
    const pairVpW = fxlPartnerChapter?.fixed_viewport?.[0] ?? vpW;
    const pairVpH = fxlPartnerChapter?.fixed_viewport?.[1] ?? vpH;
    const totalLogicalW = hasPair ? vpW + pairVpW + 8 : vpW;
    const totalLogicalH = hasPair ? Math.max(vpH, pairVpH) : vpH;
    const fitScale = Math.min(
      Math.max(0.2, (stageSize.w - 32) / Math.max(1, totalLogicalW)),
      Math.max(0.2, (stageSize.h - 32) / Math.max(1, totalLogicalH)),
      2.5,
    );
    const scale = fxlZoom === 'fit' ? fitScale : fxlZoom;
    return (
      <div
        data-testid={hasPair ? 'epub-fxl-spread' : undefined}
        className="flex min-h-full min-w-full items-center-safe justify-center-safe gap-2 p-4"
      >
        <div
          data-testid="epub-fxl-canvas"
          className="relative shrink-0 overflow-hidden rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] shadow-sm"
          style={{
            width: `${Math.round(vpW * scale)}px`,
            height: `${Math.round(vpH * scale)}px`,
          }}
        >
          <article
            ref={contentRef}
            data-testid="epub-chapter-article"
            data-ov-print-root=""
            lang={lang}
            onClick={onClick}
            onContextMenu={onContextMenu}
            className={`ov-epub-content ov-epub-fixed-layout ${publisherClass}`}
            style={{
              width: `${vpW}px`,
              height: `${vpH}px`,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            dangerouslySetInnerHTML={{ __html: processedHtml }}
          />
        </div>
        {hasPair && partnerHtml && (
          <div
            data-testid="epub-fxl-canvas-partner"
            className="relative shrink-0 overflow-hidden rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] shadow-sm"
            style={{
              width: `${Math.round(pairVpW * scale)}px`,
              height: `${Math.round(pairVpH * scale)}px`,
            }}
          >
            <article
              lang={lang}
              onClick={onClick}
              className={`ov-epub-content ov-epub-fixed-layout ${publisherClass}`}
              style={{
                width: `${pairVpW}px`,
                height: `${pairVpH}px`,
                transform: `scale(${scale})`,
                transformOrigin: 'top left',
              }}
              dangerouslySetInnerHTML={{ __html: partnerHtml }}
            />
          </div>
        )}
      </div>
    );
  }

  function renderHorizontalPages() {
    return (
      <div
        data-testid="epub-paginated-track"
        className="shrink-0"
        style={{
          minWidth: trackWidth ? `${trackWidth}px` : undefined,
          height: `${Math.max(240, stageSize.h)}px`,
        }}
      >
        <article
          ref={contentRef}
          data-testid="epub-chapter-article"
          data-ov-print-root=""
          lang={lang}
          data-ov-dir={contentDir}
          {...readerTextAttrs}
          onClick={onClick}
          onMouseOver={onMouseOver}
          onMouseOut={onMouseOut}
          onContextMenu={onContextMenu}
          className={`ov-epub-content ov-epub-paginated ${
            layout === 'single' ? 'ov-epub-paginated-single' : ''
          } ${publisherClass}`}
          style={
            {
              ...readerTextStyle,
              padding: 0,
              width: `${Math.max(280, stageSize.w)}px`,
              height: `${paginatedColumnHeight}px`,
              maxHeight: `${paginatedColumnHeight}px`,
              boxSizing: 'border-box',
              columnCount: layout === 'spread' ? 2 : 1,
              columnGap: `${COLUMN_GAP}px`,
              columnFill: 'auto',
              '--ov-page-h': `${paginatedColumnHeight}px`,
            } as ArticleStyle
          }
          dangerouslySetInnerHTML={{ __html: processedHtml }}
        />
      </div>
    );
  }

  function renderVerticalPages() {
    return (
      <div
        data-testid="epub-paginated-track"
        className="shrink-0"
        style={{
          minWidth: verticalStepMode === 'page' && trackWidth ? `${trackWidth}px` : undefined,
          height: `${Math.max(240, stageSize.h)}px`,
        }}
      >
        <article
          ref={contentRef}
          data-testid="epub-chapter-article"
          data-ov-print-root=""
          lang={lang}
          {...readerTextAttrs}
          onClick={onClick}
          onMouseOver={onMouseOver}
          onMouseOut={onMouseOut}
          onContextMenu={onContextMenu}
          className={`ov-epub-content ov-epub-vertical ov-epub-paginated ${publisherClass}`}
          style={
            {
              ...readerTextStyle,
              padding: 0,
              width: 'fit-content',
              height: `${Math.max(240, stageSize.h)}px`,
              maxHeight: `${Math.max(240, stageSize.h)}px`,
              boxSizing: 'border-box',
              '--ov-page-h': `${Math.max(240, stageSize.h)}px`,
            } as ArticleStyle
          }
          dangerouslySetInnerHTML={{ __html: processedHtml }}
        />
      </div>
    );
  }

  function renderScroll(current: EpubChapterContent) {
    return (
      <>
        <article
          ref={contentRef}
          data-testid="epub-chapter-article"
          data-ov-print-root=""
          lang={lang}
          data-ov-dir={contentDir}
          {...readerTextAttrs}
          onClick={onClick}
          onMouseOver={onMouseOver}
          onMouseOut={onMouseOut}
          onContextMenu={onContextMenu}
          className={`ov-epub-content ${publisherClass} ${
            writingMode === 'vertical' ? 'ov-epub-vertical' : ''
          } ${isPaginated ? 'ov-epub-paginated' : ''} ${
            isLargeChapterScroll ? 'ov-epub-large-scroll' : ''
          } ${!isPaginated && writingMode === 'horizontal' ? 'mx-auto px-9 pb-6 pt-5' : ''}`}
          style={
            {
              ...readerTextStyle,
              ...(!isPaginated && writingMode === 'horizontal'
                ? {
                    maxWidth: computeMeasureMaxWidth(measureWidth) ?? 'none',
                    paddingBlock: `${padPx}px`,
                  }
                : isPaginated
                  ? { padding: 0 }
                  : { padding: `${padPx}px` }),
              ...(writingMode === 'vertical'
                ? {
                    width: 'fit-content',
                    height: `${Math.max(240, stageSize.h)}px`,
                    maxHeight: `${Math.max(240, stageSize.h)}px`,
                    boxSizing: 'border-box',
                    '--ov-page-h': `${Math.max(240, stageSize.h)}px`,
                  }
                : undefined),
            } as ArticleStyle
          }
          dangerouslySetInnerHTML={{ __html: processedHtml }}
        />
        {!isPaginated && writingMode === 'horizontal' && (
          <div
            data-testid="epub-scroll-chapter-nav"
            className="mx-auto flex items-center justify-between gap-3 border-t border-[var(--ov-border-subtle)] px-9 py-4 text-xs"
            style={{ maxWidth: computeMeasureMaxWidth(measureWidth) ?? 'none' }}
          >
            <button
              type="button"
              data-testid="epub-scroll-prev-chapter"
              disabled={current.prev_index === null}
              onClick={() =>
                current.prev_index !== null && void loadChapter(current.prev_index, 0, null, 'start')
              }
              className="ov-btn-ghost border border-[var(--ov-border)] px-3 py-1"
            >
              ← {t('epub_viewer.prev_chapter')}
            </button>
            <button
              type="button"
              data-testid="epub-scroll-next-chapter"
              disabled={current.next_index === null}
              onClick={() =>
                current.next_index !== null && void loadChapter(current.next_index, 0, null, 'start')
              }
              className="ov-btn-ghost border border-[var(--ov-border)] px-3 py-1"
            >
              {t('epub_viewer.next_chapter')} →
            </button>
          </div>
        )}
      </>
    );
  }

  function renderEmpty() {
    if (loadError) {
      return (
        <div className="flex min-h-full w-full p-6 text-center text-sm">
          <div
            data-testid="epub-load-error"
            role="alert"
            className="m-auto flex max-w-md flex-col items-center gap-3"
          >
            <p className="break-words text-[var(--ov-danger)]">{loadError.message}</p>
            <button
              type="button"
              data-testid="epub-load-retry"
              onClick={loadError.retry}
              className="rounded border border-[var(--ov-border)] bg-[var(--ov-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ov-fg)] hover:border-[var(--ov-fg)]"
            >
              {t('app_shell.reload_file')}
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="flex h-full items-center justify-center text-sm text-[var(--ov-muted)]">
        {t('epub_viewer.loading')}
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
      style={
        isPaginated
          ? {
              paddingBlock: `${Math.min(padPx, 28)}px`,
              paddingInline: `${padPx}px`,
            }
          : undefined
      }
    >
      <div
        ref={stageRef}
        data-testid="epub-reading-stage"
        onClick={onStageClick}
        onScroll={onStageScroll}
        onWheel={onStageWheel}
        onLoadCapture={onStageLoad}
        className={`min-h-0 min-w-0 flex-1 ${
          isPaginated
            ? 'overflow-x-auto overflow-y-hidden'
            : writingMode === 'vertical'
              ? 'overflow-x-auto overflow-y-hidden'
              : 'overflow-y-auto overflow-x-hidden'
        }${hidePaginatedScrollbar ? ' ov-scrollbar-none' : ''}${
          chapter && writingMode === 'vertical' && !isFixedLayout ? ' ov-epub-vertical' : ''
        }`}
      >
        {!chapter
          ? renderEmpty()
          : isFixedLayout
            ? renderFixedLayout(chapter)
            : isPaginated && writingMode === 'horizontal'
              ? renderHorizontalPages()
              : isPaginated && writingMode === 'vertical'
                ? renderVerticalPages()
                : renderScroll(chapter)}
      </div>
    </div>
  );
}
