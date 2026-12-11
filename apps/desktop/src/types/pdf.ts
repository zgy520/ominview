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
  PdfSearchMatch,
  PdfSearchMatchRect,
  PdfSearchProgress,
  PdfSearchResponse,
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

export interface PdfRenderCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PdfRenderPriority = 'high' | 'normal' | 'low';
