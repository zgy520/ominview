import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconSidebar } from './Icons';
import { ViewerMenuControls, ViewerStatusItems } from './ShellSlots';
import { buildOfficeMediaAssetUrl, engineClient } from '../services/engineClient';
import { getViewerState, useAppStore } from '../store/appStore';
import { registerViewerFlusher } from '../utils/viewerFlush';
import { registerViewportFitController } from '../utils/viewportFitRegistry';
import type {
  AnchorCoordinate,
  ContentWidthMode,
  DocOpenResponse,
  OfficeDocumentInfo,
  OfficeTabViewState,
  PptxSlideContent,
  SheetRangeResponse,
} from '../types/engine';

interface OfficeViewerProps {
  tab: DocOpenResponse;
}

const ROW_H = 26;
const HEADER_H = 26;
const ROW_GUTTER = 58;
const DEFAULT_COL_W = 140;
const MIN_COL_W = 64;
const MAX_COL_W = 420;
const MAX_VIRTUAL_PX = 1_400_000;

function colIndexToLetters(col: number): string {
  let n = col + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function rewriteOfficeMediaHtml(rawHtml: string, docId: number): string {
  return rawHtml.replace(/data-ov-media="([A-Za-z0-9_.-]+)"/g, (_match, mediaId: string) => {
    const url = buildOfficeMediaAssetUrl(docId, mediaId);
    return `src="${url}"`;
  });
}

function readCssVar(el: HTMLElement | null, name: string, fallback: string): string {
  if (!el || typeof getComputedStyle === 'undefined') return fallback;
  const val = getComputedStyle(el).getPropertyValue(name).trim();
  return val || fallback;
}

interface SpreadsheetViewProps {
  docId: number;
  info: OfficeDocumentInfo;
  initialSheetIndex: number;
  initialRow: number;
  initialCol: number;
  initialFreezeHeader: boolean;
  onStateChange: (patch: {
    sheetIndex?: number;
    selectedRow?: number;
    selectedCol?: number;
    freezeHeader?: boolean;
  }) => void;
}

function SpreadsheetCanvasView({
  docId,
  info,
  initialSheetIndex,
  initialRow,
  initialCol,
  initialFreezeHeader,
  onStateChange,
}: SpreadsheetViewProps) {
  const { t, i18n } = useTranslation('common');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [sheetIndex, setSheetIndex] = useState<number>(
    Math.min(Math.max(0, initialSheetIndex), Math.max(0, info.sheets.length - 1)),
  );
  const [freezeHeader, setFreezeHeader] = useState<boolean>(initialFreezeHeader);
  const [selectedRow, setSelectedRow] = useState<number>(Math.max(0, initialRow));
  const [selectedCol, setSelectedCol] = useState<number>(Math.max(0, initialCol));
  const [colWidths, setColWidths] = useState<Record<number, number>>({});
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 860, h: 520 });
  const [rowStart, setRowStart] = useState<number>(Math.max(0, initialRow));
  const [colStart, setColStart] = useState<number>(0);
  const [rangeData, setRangeData] = useState<SheetRangeResponse | null>(null);
  const [headerRowData, setHeaderRowData] = useState<string[]>([]);
  const [copiedNotice, setCopiedNotice] = useState<boolean>(false);

  const dragRef = useRef<{ col: number; startX: number; startW: number } | null>(null);

  const getColWidth = useCallback(
    (colIdx: number) => colWidths[colIdx] ?? DEFAULT_COL_W,
    [colWidths],
  );

  // Track outer stage dimensions (never the scroller itself, preventing scrollbar oscillation)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const nextW = el.clientWidth;
      const nextH = el.clientHeight;
      if (nextW > 0 && nextH > 0) {
        setViewportSize((prev) =>
          prev.w === nextW && prev.h === nextH ? prev : { w: nextW, h: nextH },
        );
      }
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, []);

  const visibleRowCapacity = Math.max(12, Math.ceil((viewportSize.h - HEADER_H) / ROW_H) + 4);
  const visibleColCapacity = Math.max(8, Math.ceil(viewportSize.w / MIN_COL_W) + 2);

  // Fetch active viewport cell window
  useEffect(() => {
    let active = true;
    void engineClient
      .officeSheetRange(docId, sheetIndex, rowStart, visibleRowCapacity, colStart, visibleColCapacity)
      .then((res) => {
        if (active) setRangeData(res);
      });
    return () => {
      active = false;
    };
  }, [docId, sheetIndex, rowStart, visibleRowCapacity, colStart, visibleColCapacity]);

  // Keep row 0 fetched separately when freezeHeader is active and scrolled down
  useEffect(() => {
    if (!freezeHeader || rowStart === 0) return;
    let active = true;
    void engineClient
      .officeSheetRange(docId, sheetIndex, 0, 1, colStart, visibleColCapacity)
      .then((res) => {
        if (active) setHeaderRowData(res.rows[0] ?? []);
      });
    return () => {
      active = false;
    };
  }, [docId, sheetIndex, freezeHeader, rowStart, colStart, visibleColCapacity]);

  const totalRows = rangeData?.total_rows ?? info.sheets[sheetIndex]?.row_count ?? 0;
  const totalCols = rangeData?.total_cols ?? info.sheets[sheetIndex]?.col_count ?? 0;

  // Lookup value of selected cell from currently loaded buffer or frozen header
  const selectedCellValue = useMemo(() => {
    if (selectedRow === 0 && rowStart > 0 && freezeHeader) {
      return headerRowData[selectedCol - colStart] ?? '';
    }
    if (!rangeData) return '';
    const relR = selectedRow - rangeData.row_start;
    const relC = selectedCol - rangeData.col_start;
    if (relR >= 0 && relR < rangeData.rows.length) {
      return rangeData.rows[relR]?.[relC] ?? '';
    }
    return '';
  }, [selectedRow, selectedCol, rowStart, colStart, freezeHeader, headerRowData, rangeData]);

  const copySelectedCell = useCallback(() => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(selectedCellValue);
      setCopiedNotice(true);
      window.setTimeout(() => setCopiedNotice(false), 1200);
    }
  }, [selectedCellValue]);

  // Handle Ctrl+C shortcut on spreadsheet
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        const activeTag = document.activeElement?.tagName.toLowerCase();
        if (activeTag !== 'input' && activeTag !== 'textarea') {
          copySelectedCell();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [copySelectedCell]);

  // Mouse column resize listeners
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const nextW = Math.max(MIN_COL_W, Math.min(MAX_COL_W, drag.startW + (e.clientX - drag.startX)));
      setColWidths((prev) => ({ ...prev, [drag.col]: nextW }));
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Draw spreadsheet grid onto HiDPI Canvas 2D
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const w = Math.max(300, viewportSize.w);
    const h = Math.max(200, viewportSize.h);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bg = readCssVar(containerRef.current, '--ov-bg', '#ffffff');
    const surface = readCssVar(containerRef.current, '--ov-surface', '#f4f5f7');
    const fg = readCssVar(containerRef.current, '--ov-fg', '#111827');
    const muted = readCssVar(containerRef.current, '--ov-muted', '#6b7280');
    const border = readCssVar(containerRef.current, '--ov-border', '#e5e7eb');
    const accent = readCssVar(containerRef.current, '--ov-accent', '#2563eb');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Column layout within viewport
    const visCols: { col: number; x: number; w: number }[] = [];
    let curX = ROW_GUTTER;
    for (let c = colStart; c < Math.max(totalCols, colStart + 16) && curX < w; c += 1) {
      const cw = getColWidth(c);
      visCols.push({ col: c, x: curX, w: cw });
      curX += cw;
    }

    // Header strip
    ctx.fillStyle = surface;
    ctx.fillRect(0, 0, w, HEADER_H);
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, HEADER_H);
    ctx.lineTo(w, HEADER_H);
    ctx.stroke();

    ctx.font = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    for (const vc of visCols) {
      ctx.fillText(colIndexToLetters(vc.col), vc.x + vc.w / 2, HEADER_H / 2);
      ctx.beginPath();
      ctx.moveTo(vc.x + vc.w, 0);
      ctx.lineTo(vc.x + vc.w, h);
      ctx.stroke();
    }

    // Row gutter vertical border
    ctx.beginPath();
    ctx.moveTo(ROW_GUTTER, 0);
    ctx.lineTo(ROW_GUTTER, h);
    ctx.stroke();

    // Render body rows (optionally freeze row 0 at slot 0)
    const maxBodySlots = Math.ceil((h - HEADER_H) / ROW_H);
    ctx.font = '12px system-ui, -apple-system, "Segoe UI", "Microsoft YaHei UI", sans-serif';

    for (let slot = 0; slot < maxBodySlots; slot += 1) {
      const y = HEADER_H + slot * ROW_H;
      let actualRow: number;
      let cells: string[] = [];

      if (freezeHeader && slot === 0) {
        actualRow = 0;
        if (rowStart === 0 && rangeData && rangeData.rows.length > 0) {
          cells = rangeData.rows[0] ?? [];
        } else {
          cells = headerRowData;
        }
      } else {
        const offset = freezeHeader ? rowStart + slot - (rowStart === 0 ? 0 : 1) : rowStart + slot;
        actualRow = freezeHeader && rowStart === 0 ? slot : offset;
        if (rangeData && actualRow >= rangeData.row_start) {
          const localIdx = actualRow - rangeData.row_start;
          cells = rangeData.rows[localIdx] ?? [];
        }
      }

      if (actualRow >= totalRows && totalRows > 0) break;

      // Frozen header row tint
      if (freezeHeader && actualRow === 0) {
        ctx.fillStyle = surface;
        ctx.fillRect(0, y, w, ROW_H);
      }

      // Row number gutter
      ctx.fillStyle = surface;
      ctx.fillRect(0, y, ROW_GUTTER, ROW_H);
      ctx.fillStyle = muted;
      ctx.textAlign = 'center';
      ctx.fillText(String(actualRow + 1), ROW_GUTTER / 2, y + ROW_H / 2);

      // Cells
      ctx.textAlign = 'left';
      for (const vc of visCols) {
        const relC = rangeData ? vc.col - rangeData.col_start : vc.col - colStart;
        const val = relC >= 0 && relC < cells.length ? cells[relC] ?? '' : '';

        if (actualRow === selectedRow && vc.col === selectedCol) {
          ctx.fillStyle = 'rgba(37, 99, 235, 0.14)';
          ctx.fillRect(vc.x, y, vc.w, ROW_H);
          ctx.strokeStyle = accent;
          ctx.lineWidth = 2;
          ctx.strokeRect(vc.x + 1, y + 1, vc.w - 2, ROW_H - 2);
          ctx.lineWidth = 1;
          ctx.strokeStyle = border;
        }

        if (val) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(vc.x + 4, y, Math.max(0, vc.w - 8), ROW_H);
          ctx.clip();
          ctx.fillStyle = fg;
          ctx.fillText(val, vc.x + 8, y + ROW_H / 2);
          ctx.restore();
        }
      }

      ctx.strokeStyle = border;
      ctx.beginPath();
      ctx.moveTo(0, y + ROW_H);
      ctx.lineTo(w, y + ROW_H);
      ctx.stroke();
    }
  }, [
    viewportSize,
    rangeData,
    headerRowData,
    rowStart,
    colStart,
    totalRows,
    totalCols,
    selectedRow,
    selectedCol,
    freezeHeader,
    getColWidth,
  ]);

  const virtualHeight = Math.min(
    Math.max(HEADER_H + ROW_H, totalRows * ROW_H + HEADER_H),
    MAX_VIRTUAL_PX,
  );

  const virtualWidth = useMemo(() => {
    let totalW = ROW_GUTTER;
    for (let c = 0; c < totalCols; c += 1) {
      totalW += getColWidth(c);
    }
    return totalW;
  }, [totalCols, getColWidth]);

  function handleGridMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    const el = scrollerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    // Ignore clicks on native scrollbar tracks
    if (clickX >= el.clientWidth || clickY >= el.clientHeight) {
      return;
    }

    // Column width drag handle near header border
    if (clickY <= HEADER_H && clickX > ROW_GUTTER) {
      let curX = ROW_GUTTER;
      for (let c = colStart; c < totalCols; c += 1) {
        const cw = getColWidth(c);
        if (Math.abs(clickX - (curX + cw)) <= 6) {
          dragRef.current = { col: c, startX: e.clientX, startW: cw };
          return;
        }
        curX += cw;
      }
      return;
    }

    if (clickY <= HEADER_H || clickX <= ROW_GUTTER) return;

    const slot = Math.floor((clickY - HEADER_H) / ROW_H);
    const clickedRow =
      freezeHeader && slot === 0
        ? 0
        : freezeHeader && rowStart > 0
          ? rowStart + slot - 1
          : rowStart + slot;

    let clickedCol = colStart;
    let curX = ROW_GUTTER;
    for (let c = colStart; c < totalCols; c += 1) {
      const cw = getColWidth(c);
      if (clickX >= curX && clickX < curX + cw) {
        clickedCol = c;
        break;
      }
      curX += cw;
    }

    if (clickedRow < totalRows && clickedCol < totalCols) {
      setSelectedRow(clickedRow);
      setSelectedCol(clickedCol);
      onStateChange({ selectedRow: clickedRow, selectedCol: clickedCol });
    }
  }

  function handleScroll(e: React.UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    if (virtualHeight <= el.clientHeight) {
      setRowStart((prev) => (prev === 0 ? prev : 0));
    } else {
      const maxScrollTop = Math.max(1, virtualHeight - el.clientHeight);
      const maxRowStart = Math.max(0, totalRows - Math.max(1, visibleRowCapacity - 4));
      const ratio = el.scrollTop / maxScrollTop;
      const nextRow = Math.min(maxRowStart, Math.max(0, Math.round(ratio * maxRowStart)));
      setRowStart((prev) => (prev === nextRow ? prev : nextRow));
    }

    let accW = 0;
    let nextCol = 0;
    for (let c = 0; c < totalCols; c += 1) {
      const cw = getColWidth(c);
      if (accW + cw > el.scrollLeft) {
        nextCol = c;
        break;
      }
      accW += cw;
    }
    setColStart((prev) => (prev === nextCol ? prev : nextCol));
  }

  const fmtRows = new Intl.NumberFormat(i18n.language).format(totalRows);
  const fmtCols = new Intl.NumberFormat(i18n.language).format(totalCols);
  const cellRefLabel = `${colIndexToLetters(selectedCol)}${selectedRow + 1}`;

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Compact Single-Row Formula Preview Strip */}
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-2 border-b border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] px-2.5 py-1 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            data-testid="office-cell-ref"
            className="ov-num rounded border border-[var(--ov-border)] bg-[var(--ov-surface)] px-2 py-0.5 font-mono text-[11px] font-medium"
          >
            {cellRefLabel}
          </span>
          <div
            data-testid="office-cell-value"
            className="min-w-0 flex-1 truncate rounded border border-[var(--ov-border-subtle)] bg-[var(--ov-surface)] px-2 py-0.5 font-mono text-[11px]"
          >
            {selectedCellValue || t('office_viewer.cell_empty')}
          </div>
        </div>
      </div>

      {/* Spreadsheet Menu Bar Controls */}
      <ViewerMenuControls>
        <button type="button" onClick={copySelectedCell} className="ov-btn-ghost">
          {copiedNotice ? t('office_viewer.copied') : t('office_viewer.copy_cell')}
        </button>
        <button
          type="button"
          onClick={() => {
            const next = !freezeHeader;
            setFreezeHeader(next);
            onStateChange({ freezeHeader: next });
          }}
          className={`ov-btn-ghost ${freezeHeader ? 'ov-btn-ghost-active' : ''}`}
        >
          {t('office_viewer.freeze_header')}
        </button>
      </ViewerMenuControls>

      {/* Spreadsheet Bottom Status Items */}
      <ViewerStatusItems>
        <span className="ov-num font-mono text-[11px]">
          {t('office_viewer.meta_dims', { rows: fmtRows, cols: fmtCols })}
        </span>
      </ViewerStatusItems>

      {/* Decoupled Canvas Layer + Virtual Scrollbar Overlay */}
      <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          data-testid="office-sheet-canvas"
          className="pointer-events-none absolute inset-0 block"
          style={{ width: `${viewportSize.w}px`, height: `${viewportSize.h}px` }}
        />
        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          onMouseDown={handleGridMouseDown}
          data-testid="office-sheet-scroller"
          className="absolute inset-0 cursor-cell overflow-auto bg-transparent"
        >
          <div style={{ width: `${virtualWidth}px`, height: `${virtualHeight}px` }} />
        </div>
      </div>

      {/* Multi-Sheet Bottom Tabs */}
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-[var(--ov-border)] bg-[var(--ov-chrome)] px-2 py-1 text-xs">
        {info.sheets.map((sh) => (
          <button
            key={sh.index}
            type="button"
            onClick={() => {
              setSheetIndex(sh.index);
              setRowStart(0);
              setSelectedRow(0);
              setSelectedCol(0);
              if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
              onStateChange({ sheetIndex: sh.index, selectedRow: 0, selectedCol: 0 });
            }}
            className={`shrink-0 rounded-md px-2.5 py-0.5 transition-colors ${
              sheetIndex === sh.index
                ? 'border border-[var(--ov-border)] bg-[var(--ov-bg)] font-medium text-[var(--ov-fg)] shadow-2xs'
                : 'border border-transparent text-[var(--ov-muted)] hover:bg-[var(--ov-surface-hover)] hover:text-[var(--ov-fg)]'
            }`}
          >
            {sh.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function parsePersistedOfficeState(
  raw: Record<string, unknown> | null | undefined,
): OfficeTabViewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const nonNegInt = (v: unknown, def: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : def;
  return {
    sheetIndex: nonNegInt(raw.sheetIndex, 0),
    selectedRow: nonNegInt(raw.selectedRow, 0),
    selectedCol: nonNegInt(raw.selectedCol, 0),
    freezeHeader: typeof raw.freezeHeader === 'boolean' ? raw.freezeHeader : true,
    slideIndex: nonNegInt(raw.slideIndex, 0),
    outlineOpen: typeof raw.outlineOpen === 'boolean' ? raw.outlineOpen : true,
    paragraphIndex: nonNegInt(raw.paragraphIndex, 0),
    docxWidthMode:
      raw.docxWidthMode === 'standard' ||
      raw.docxWidthMode === 'wide' ||
      raw.docxWidthMode === 'full'
        ? raw.docxWidthMode
        : undefined,
  };
}

export function OfficeViewer({ tab }: OfficeViewerProps) {
  const { t, i18n } = useTranslation('common');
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
  const [outlineOpen, setOutlineOpen] = useState<boolean>(saved?.outlineOpen ?? true);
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

  const docxStageRef = useRef<HTMLDivElement | null>(null);

  const latestRef = useRef({
    sheetIndex,
    selectedRow,
    selectedCol,
    freezeHeader,
    slideIndex,
    outlineOpen,
    paragraphIndex,
    docxWidthMode,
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

  // Register unified Viewport Fit controller for DOCX only (spreadsheets stay horizontally scrollable)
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
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        setSlideIndex((prev) => Math.min(Math.max(0, info.slide_count - 1), prev + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        setSlideIndex((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [info]);

  // Scroll to restored DOCX paragraph after mount
  useEffect(() => {
    if (!info || info.kind !== 'docx' || paragraphIndex <= 0) return;
    const el = docxStageRef.current?.querySelector(`#ov-p-${paragraphIndex}`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView();
    }
  }, [info, paragraphIndex]);

  const docxHtmlWithMedia = useMemo(() => {
    if (!info?.docx_html) return '';
    return rewriteOfficeMediaHtml(info.docx_html, tab.doc_id);
  }, [info?.docx_html, tab.doc_id]);

  const slideHtmlWithMedia = useMemo(() => {
    if (!activeSlide?.html) return '';
    return rewriteOfficeMediaHtml(activeSlide.html, tab.doc_id);
  }, [activeSlide?.html, tab.doc_id]);

  if (!info) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-[var(--ov-muted)]">
        {t('office_viewer.loading')}
      </div>
    );
  }

  if (info.kind === 'legacy_unsupported') {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <section
          data-testid="office-legacy-card"
          className="flex w-full max-w-lg flex-col gap-3 rounded-lg border border-[var(--ov-border)] bg-[var(--ov-surface)] p-6"
        >
          <h2 className="text-base font-semibold text-[var(--ov-fg)]">
            {t('office_viewer.legacy_title', { ext: info.format_ext })}
          </h2>
          <p className="text-sm text-[var(--ov-muted)]">{t('office_viewer.legacy_desc')}</p>
        </section>
      </div>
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
    const docxWidthClass =
      docxWidthMode === 'full'
        ? 'max-w-none'
        : docxWidthMode === 'wide'
          ? 'max-w-5xl'
          : 'max-w-3xl';
    return (
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {outlineOpen && (
            <aside
              data-testid="docx-outline-sidebar"
              className="w-60 shrink-0 overflow-auto border-e border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-3 text-xs"
            >
              {info.docx_outline.length === 0 ? (
                <p className="text-[var(--ov-muted)]">{t('office_viewer.empty_outline')}</p>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {info.docx_outline.map((item) => (
                    <li key={`${item.paragraph_index}-${item.title}`}>
                      <button
                        type="button"
                        onClick={() => {
                          setParagraphIndex(item.paragraph_index);
                          const target = docxStageRef.current?.querySelector(
                            `#ov-p-${item.paragraph_index}`,
                          );
                          target?.scrollIntoView?.({ behavior: 'smooth' });
                        }}
                        style={{ paddingInlineStart: `${Math.max(1, item.level) * 8}px` }}
                        className="w-full rounded py-1 pe-2 text-start text-[var(--ov-muted)] transition-colors hover:bg-[var(--ov-surface)] hover:text-[var(--ov-fg)]"
                      >
                        {item.title}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </aside>
          )}

          <div ref={docxStageRef} className="min-h-0 flex-1 overflow-auto bg-[var(--ov-surface)] p-6">
            <article
              data-testid="docx-content-article"
              className={`ov-office-doc mx-auto ${docxWidthClass} overflow-x-auto rounded-sm border border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-8 text-sm shadow-sm`}
              dangerouslySetInnerHTML={{ __html: docxHtmlWithMedia }}
            />
          </div>
        </div>

        <ViewerMenuControls>
          <button
            type="button"
            onClick={() => setOutlineOpen((o) => !o)}
            className={`ov-btn-ghost ${outlineOpen ? 'ov-btn-ghost-active' : ''}`}
          >
            <IconSidebar size={13} />
            <span>{t('office_viewer.outline_toggle')}</span>
          </button>
          <button
            type="button"
            data-testid="docx-width-btn"
            onClick={() =>
              setDocxWidthMode((m) =>
                m === 'standard' ? 'wide' : m === 'wide' ? 'full' : 'standard',
              )
            }
            className={`ov-btn-ghost ${docxWidthMode !== 'standard' ? 'ov-btn-ghost-active' : ''}`}
          >
            {t(`text_viewer.md_width_${docxWidthMode}`)}
          </button>
        </ViewerMenuControls>

        <ViewerStatusItems>
          {info.has_complex_elements && (
            <span data-testid="office-complex-notice" className="text-[11px]">
              {t('office_viewer.complex_notice')}
            </span>
          )}
        </ViewerStatusItems>
      </div>
    );
  }

  // PPTX slide viewer
  const totalSlidesFmt = new Intl.NumberFormat(i18n.language).format(info.slide_count);
  const currentSlideFmt = new Intl.NumberFormat(i18n.language).format(slideIndex + 1);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="w-52 shrink-0 overflow-auto border-e border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-2.5 text-xs">
          <ul className="flex flex-col gap-1">
            {info.slides.map((s) => (
              <li key={s.slide_index}>
                <button
                  type="button"
                  onClick={() => setSlideIndex(s.slide_index)}
                  className={`w-full rounded px-2.5 py-2 text-start transition-colors ${
                    s.slide_index === slideIndex
                      ? 'bg-[var(--ov-surface)] font-medium text-[var(--ov-fg)]'
                      : 'text-[var(--ov-muted)] hover:bg-[var(--ov-surface)] hover:text-[var(--ov-fg)]'
                  }`}
                >
                  <div className="ov-num text-[10px] text-[var(--ov-muted)]">{s.slide_index + 1}</div>
                  <div className="truncate">{s.title}</div>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <div className="flex min-h-0 flex-1 items-center-safe justify-center-safe overflow-auto bg-[var(--ov-surface)] p-6">
          <div
            data-testid="pptx-slide-stage"
            style={{ aspectRatio: String(info.aspect_ratio || 16 / 9) }}
            className="ov-office-slide flex w-full max-w-4xl flex-col justify-center-safe overflow-auto rounded-sm border border-[var(--ov-border-subtle)] bg-[var(--ov-bg)] p-8 shadow-md"
            dangerouslySetInnerHTML={{ __html: slideHtmlWithMedia }}
          />
        </div>
      </div>

      <ViewerMenuControls>
        <div className="ov-segmented">
          <button
            type="button"
            disabled={slideIndex <= 0}
            onClick={() => setSlideIndex((s) => Math.max(0, s - 1))}
            className="ov-seg-item disabled:opacity-40"
          >
            {t('office_viewer.prev_slide')}
          </button>
          <button
            type="button"
            disabled={slideIndex >= info.slide_count - 1}
            onClick={() => setSlideIndex((s) => Math.min(info.slide_count - 1, s + 1))}
            className="ov-seg-item disabled:opacity-40"
          >
            {t('office_viewer.next_slide')}
          </button>
        </div>
      </ViewerMenuControls>

      <ViewerStatusItems>
        <span className="ov-num font-mono text-[11px]">
          {t('office_viewer.slide_counter', {
            current: currentSlideFmt,
            total: totalSlidesFmt,
          })}
        </span>
        {info.has_complex_elements && (
          <span data-testid="office-complex-notice" className="text-[11px]">
            {t('office_viewer.complex_notice')}
          </span>
        )}
      </ViewerStatusItems>
    </div>
  );
}
