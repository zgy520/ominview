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
}

export type {
  DocxOutlineItem,
  OfficeDocumentInfo,
  OfficeKind,
  PptxSlideContent,
  PptxSlideSummary,
  SheetMeta,
  SheetRangeResponse,
} from '../generated/office';
