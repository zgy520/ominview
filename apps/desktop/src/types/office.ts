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

export type OfficeKind = 'spreadsheet' | 'docx' | 'pptx' | 'legacy_unsupported';

export interface SheetMeta {
  index: number;
  name: string;
  row_count: number;
  col_count: number;
}

export interface SheetRangeResponse {
  sheet_index: number;
  sheet_name: string;
  total_rows: number;
  total_cols: number;
  row_start: number;
  col_start: number;
  rows: string[][];
}

export interface DocxOutlineItem {
  title: string;
  level: number;
  paragraph_index: number;
}

export interface PptxSlideSummary {
  slide_index: number;
  title: string;
}

export interface PptxSlideContent {
  slide_index: number;
  title: string;
  html: string;
  aspect_ratio: number;
}

export interface OfficeDocumentInfo {
  kind: OfficeKind;
  title: string;
  format_ext: string;
  has_complex_elements: boolean;
  sheets: SheetMeta[];
  docx_html: string | null;
  docx_outline: DocxOutlineItem[];
  slide_count: number;
  slides: PptxSlideSummary[];
  aspect_ratio: number;
}
