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

export interface PdfPageMetric {
  page_index: number;
  width_pt: number;
  height_pt: number;
  label?: string | null;
}

export interface PdfOutlineItem {
  title: string;
  level: number;
  page_index: number | null;
  target_y?: number | null;
}

export interface PdfDocumentMetadata {
  title?: string | null;
  author?: string | null;
  subject?: string | null;
  keywords?: string | null;
  creator?: string | null;
  producer?: string | null;
  creation_date?: string | null;
  mod_date?: string | null;
  pdf_version?: string | null;
  permissions?: number;
  encrypted?: boolean;
}

export interface PdfAttachmentItem {
  index: number;
  name: string;
  size_bytes: number;
  modified_date?: string | null;
}

export interface PdfDocumentInfo {
  plugin_installed: boolean;
  password_required?: boolean;
  page_count: number;
  title: string;
  pages: PdfPageMetric[];
  outline: PdfOutlineItem[];
  metadata?: PdfDocumentMetadata;
  attachments?: PdfAttachmentItem[];
}

export type PdfLinkTarget =
  | { target_kind: 'internal_page'; page_index: number; target_y?: number | null }
  | { target_kind: 'external_uri'; uri: string };

export interface PdfPageLink {
  x: number;
  y: number;
  w: number;
  h: number;
  target: PdfLinkTarget;
  label?: string | null;
}

export interface PdfPageAnnotation {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: string;
  contents: string;
  author?: string | null;
  modified_date?: string | null;
}

export interface PdfDocumentAnnotationItem extends PdfPageAnnotation {
  page_index: number;
  annot_index: number;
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

export interface PdfTextSpan {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  angle_deg?: number;
}

export interface PdfContentBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
