import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engineClient } from '../services/engineClient';
import { getViewerState, useAppStore } from '../store/appStore';
import type {
  AnchorCoordinate,
  ContentWidthMode,
  DocOpenResponse,
  OfficeDocumentInfo,
  OfficeTabViewState,
  PptxSlideContent,
} from '../types/engine';
import { normalizeAppError } from '../utils/appError';
import { registerViewerFlusher } from '../utils/viewerFlush';
import { registerViewportFitController } from '../utils/viewportFitRegistry';
import { DocxReaderView } from './office/DocxReaderView';
import { LegacyUnsupportedCard } from './office/LegacyUnsupportedCard';
import { parsePersistedOfficeState } from './office/officeHelpers';
import { PptxStageView } from './office/PptxStageView';
import { SpreadsheetCanvasView } from './office/SpreadsheetCanvasView';

interface OfficeViewerProps {
  tab: DocOpenResponse;
}

export function OfficeViewer({ tab }: OfficeViewerProps) {
  const { t } = useTranslation('common');
  const saved =
    getViewerState<OfficeTabViewState>(tab.doc_id) ??
    parsePersistedOfficeState(tab.view_state);

  const initialAnchorSheetName =
    tab.last_anchor?.kind === 'spreadsheet_cell' ? tab.last_anchor.sheet : '';
  const initialAnchorRow = tab.last_anchor?.kind === 'spreadsheet_cell' ? tab.last_anchor.row : 0;
  const initialAnchorCol = tab.last_anchor?.kind === 'spreadsheet_cell' ? tab.last_anchor.col : 0;
  const initialAnchorPara =
    tab.last_anchor?.kind === 'office_paragraph' ? tab.last_anchor.paragraph_index : 0;

  const [info, setInfo] = useState<OfficeDocumentInfo | null>(null);
  const [outlineOpen, setOutlineOpen] = useState<boolean>(saved?.outlineOpen ?? false);
  const [paragraphIndex, setParagraphIndex] = useState<number>(
    saved?.paragraphIndex ?? initialAnchorPara,
  );
  const [slideIndex, setSlideIndex] = useState<number>(saved?.slideIndex ?? initialAnchorPara);
  const [activeSlide, setActiveSlide] = useState<PptxSlideContent | null>(null);
  const [sheetIndex, setSheetIndex] = useState<number>(saved?.sheetIndex ?? 0);
  const [selectedRow, setSelectedRow] = useState<number>(saved?.selectedRow ?? initialAnchorRow);
  const [selectedCol, setSelectedCol] = useState<number>(saved?.selectedCol ?? initialAnchorCol);
  const [freezeHeader, setFreezeHeader] = useState<boolean>(saved?.freezeHeader ?? true);
  const [docxWidthMode, setDocxWidthMode] = useState<ContentWidthMode>(() => {
    if (saved?.docxWidthMode) return saved.docxWidthMode;
    return useAppStore.getState().defaultFitMode === 'fit_width' ? 'full' : 'standard';
  });
  const [docxZoom, setDocxZoom] = useState<number>(saved?.docxZoom ?? 1);

  const latestRef = useRef({
    sheetIndex,
    selectedRow,
    selectedCol,
    freezeHeader,
    slideIndex,
    outlineOpen,
    paragraphIndex,
    docxWidthMode,
    docxZoom,
    info: null as OfficeDocumentInfo | null,
  });
  latestRef.current = {
    sheetIndex,
    selectedRow,
    selectedCol,
    freezeHeader,
    slideIndex,
    outlineOpen,
    paragraphIndex,
    docxWidthMode,
    docxZoom,
    info,
  };

  // Load metadata & resolve saved sheet index by anchor name if needed
  useEffect(() => {
    let active = true;
    void engineClient.officeGetInfo(tab.doc_id).then((res) => {
      if (!active) return;
      setInfo(res);
      if (res.kind === 'spreadsheet' && !saved && initialAnchorSheetName) {
        const matchedIdx = res.sheets.findIndex((s) => s.name === initialAnchorSheetName);
        if (matchedIdx >= 0) {
          setSheetIndex(matchedIdx);
        }
      }
      if (res.kind === 'pptx' && res.slide_count > 0) {
        setSlideIndex((prev) => Math.min(prev, res.slide_count - 1));
      }
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.doc_id]);

  const persistOfficeState = useCallback(async () => {
    const s = latestRef.current;
    if (!s.info) return;
    const docId = tab.doc_id;
    const store = useAppStore.getState();
    const viewSnapshot: OfficeTabViewState = {
      sheetIndex: s.sheetIndex,
      selectedRow: s.selectedRow,
      selectedCol: s.selectedCol,
      freezeHeader: s.freezeHeader,
      slideIndex: s.slideIndex,
      outlineOpen: s.outlineOpen,
      paragraphIndex: s.paragraphIndex,
      docxWidthMode: s.docxWidthMode,
      docxZoom: s.docxZoom,
    };
    store.setViewerState(docId, viewSnapshot as unknown as Record<string, unknown>);

    let anchor: AnchorCoordinate | null = null;
    if (s.info.kind === 'spreadsheet') {
      const sheetName = s.info.sheets[s.sheetIndex]?.name ?? 'Sheet1';
      anchor = {
        kind: 'spreadsheet_cell',
        sheet: sheetName,
        row: s.selectedRow,
        col: s.selectedCol,
      };
    } else if (s.info.kind === 'docx') {
      anchor = {
        kind: 'office_paragraph',
        section_id: 'docx',
        paragraph_index: s.paragraphIndex,
      };
    } else if (s.info.kind === 'pptx') {
      anchor = {
        kind: 'office_paragraph',
        section_id: 'slide',
        paragraph_index: s.slideIndex,
      };
    }

    if (anchor) {
      store.updateTabAnchor(docId, anchor);
    }
    store.updateTabViewState(docId, viewSnapshot as unknown as Record<string, unknown>, 1.0);
    await engineClient.docSaveReadingState(
      docId,
      anchor,
      1.0,
      viewSnapshot as unknown as Record<string, unknown>,
    );
  }, [tab.doc_id]);

  // Register flusher & persist tab view state & anchor on unmount
  useEffect(() => {
    const unregister = registerViewerFlusher(tab.doc_id, persistOfficeState);
    return () => {
      unregister();
      void persistOfficeState();
    };
  }, [tab.doc_id, persistOfficeState]);

  // Register unified Viewport Fit controller for DOCX only
  useEffect(() => {
    if (info?.kind !== 'docx') return;
    return registerViewportFitController(tab.doc_id, {
      fitWidth: () => setDocxWidthMode('full'),
      fitPage: () => setDocxWidthMode('wide'),
      actualSize: () => setDocxWidthMode('standard'),
      getActiveMode: () =>
        docxWidthMode === 'full'
          ? 'fit_width'
          : docxWidthMode === 'wide'
            ? 'fit_page'
            : 'actual_size',
    });
  }, [tab.doc_id, info?.kind, docxWidthMode]);

  // Debounced Office state save
  useEffect(() => {
    if (!info) return;
    const timer = window.setTimeout(() => {
      void persistOfficeState();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    tab.doc_id,
    info,
    sheetIndex,
    selectedRow,
    selectedCol,
    freezeHeader,
    slideIndex,
    outlineOpen,
    paragraphIndex,
    docxWidthMode,
    docxZoom,
    persistOfficeState,
  ]);

  // Load active PPTX slide
  useEffect(() => {
    if (!info || info.kind !== 'pptx') return;
    let active = true;
    void engineClient.officeGetSlide(tab.doc_id, slideIndex).then((res) => {
      if (active) setActiveSlide(res);
    });
    return () => {
      active = false;
    };
  }, [tab.doc_id, info, slideIndex]);

  // PPTX keyboard navigation
  useEffect(() => {
    if (!info || info.kind !== 'pptx') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName.toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea') return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        setSlideIndex((prev) => Math.min(Math.max(0, info.slide_count - 1), prev + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        setSlideIndex((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [info]);

  const handleOpenWithDefaultApp = useCallback(() => {
    void engineClient.openWithDefaultApp(tab.uri).catch((err) => {
      useAppStore.getState().setLastError(normalizeAppError(err));
    });
  }, [tab.uri]);

  if (!info) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-[var(--ov-muted)]">
        {t('office_viewer.loading')}
      </div>
    );
  }

  if (info.kind === 'legacy_unsupported') {
    return (
      <LegacyUnsupportedCard
        formatExt={info.format_ext}
        onOpenWithDefaultApp={handleOpenWithDefaultApp}
      />
    );
  }

  if (info.kind === 'spreadsheet') {
    return (
      <SpreadsheetCanvasView
        docId={tab.doc_id}
        info={info}
        initialSheetIndex={sheetIndex}
        initialRow={selectedRow}
        initialCol={selectedCol}
        initialFreezeHeader={freezeHeader}
        onOpenWithDefaultApp={handleOpenWithDefaultApp}
        onStateChange={(patch) => {
          if (patch.sheetIndex !== undefined) setSheetIndex(patch.sheetIndex);
          if (patch.selectedRow !== undefined) setSelectedRow(patch.selectedRow);
          if (patch.selectedCol !== undefined) setSelectedCol(patch.selectedCol);
          if (patch.freezeHeader !== undefined) setFreezeHeader(patch.freezeHeader);
        }}
      />
    );
  }

  if (info.kind === 'docx') {
    return (
      <DocxReaderView
        docId={tab.doc_id}
        info={info}
        outlineOpen={outlineOpen}
        onToggleOutline={(open) => setOutlineOpen((o) => (open !== undefined ? open : !o))}
        paragraphIndex={paragraphIndex}
        onSelectParagraph={setParagraphIndex}
        docxWidthMode={docxWidthMode}
        onCycleWidthMode={() =>
          setDocxWidthMode((m) =>
            m === 'standard' ? 'wide' : m === 'wide' ? 'full' : 'standard',
          )
        }
        docxZoom={docxZoom}
        onZoomChange={setDocxZoom}
        onOpenWithDefaultApp={handleOpenWithDefaultApp}
      />
    );
  }

  return (
    <PptxStageView
      docId={tab.doc_id}
      info={info}
      slideIndex={slideIndex}
      activeSlide={activeSlide}
      onSelectSlide={setSlideIndex}
      onPrevSlide={() => setSlideIndex((s) => Math.max(0, s - 1))}
      onNextSlide={() => setSlideIndex((s) => Math.min(info.slide_count - 1, s + 1))}
      onOpenWithDefaultApp={handleOpenWithDefaultApp}
    />
  );
}
