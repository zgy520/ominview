import type { ContentWidthMode } from './core';

export interface OfficeTabViewState {
  sheetIndex: number;
  selectedRow: number;
  selectedCol: number;
  freezeHeader: boolean;
  slideIndex: number;
  outlineOpen: boolean;
  paragraphIndex: number;
  docxWidthMode?: ContentWidthMode;
  docxZoom?: number;
}

export type {
  DocxOutlineItem,
  DocxPageLayout,
  OfficeDocumentInfo,
  OfficeKind,
  PptxSearchHit,
  PptxSearchResponse,
  PptxSlideContent,
  PptxSlideSummary,
  SheetCellStyle,
  SheetFormulaCell,
  SheetMergeRange,
  SheetMeta,
  SheetRangeResponse,
  SheetSearchHit,
  SheetSearchResponse,
} from '../generated/office';
