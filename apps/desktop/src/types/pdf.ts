export type {
  PdfAttachmentItem,
  PdfContentBox,
  PdfDocumentAnnotationItem,
  PdfDocumentInfo,
  PdfDocumentMetadata,
  PdfLinkTarget,
  PdfOutlineItem,
  PdfPageAnnotation,
  PdfPageLink,
  PdfPageMetric,
  PdfTextSpan,
} from '../generated/pdf';

export type PdfLayoutMode = 'continuous' | 'continuous_spread' | 'single' | 'spread';
export type PdfSidebarMode =
  | 'none'
  | 'outline'
  | 'thumbs'
  | 'bookmarks'
  | 'annotations'
  | 'attachments'
  | 'search';
export type PdfFitMode = 'custom' | 'fit_width' | 'fit_page';
export type PdfInteractionMode = 'select' | 'hand';
export type PdfPaperToneMode = 'original' | 'theme' | 'dark_soft';

export interface PdfTabViewState {
  currentPage: number;
  scrollNormY?: number;
  zoom: number;
  layout: PdfLayoutMode;
  sidebar: PdfSidebarMode;
  rotation?: number;
  fitMode?: PdfFitMode;
  interactionMode?: PdfInteractionMode;
  paperTone?: PdfPaperToneMode;
  coverPage?: boolean;
  trimMargins?: boolean;
  searchOpen?: boolean;
  searchQuery?: string;
}

export interface PdfPrintResult {
  printed: boolean;
  pages_printed: number;
  restricted: boolean;
}

export interface PdfSearchMatchRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfSearchMatch {
  page_index: number;
  rects: PdfSearchMatchRect[];
  snippet_before: string;
  snippet_match: string;
  snippet_after: string;
}

export interface PdfSearchResponse {
  total_matches: number;
  truncated: boolean;
  matches: PdfSearchMatch[];
  scanned_no_text?: boolean;
}

export interface PdfRenderCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PdfRenderPriority = 'high' | 'normal' | 'low';
