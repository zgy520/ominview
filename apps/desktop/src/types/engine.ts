export type AnchorCoordinate =
  | { kind: 'text_byte_range'; start_byte: number; end_byte: number; line_hint?: number | null }
  | { kind: 'pdf_page_rect'; page_index: number; x: number; y: number; w: number; h: number }
  | { kind: 'epub_cfi'; spine_index: number; cfi: string }
  | { kind: 'spreadsheet_cell'; sheet: string; row: number; col: number }
  | { kind: 'office_paragraph'; section_id: string; paragraph_index: number }
  | { kind: 'media_timestamp'; start_ms: number; end_ms?: number | null }
  | { kind: 'web_selection'; css_selector: string; text_quote: string; url_fragment?: string | null };

export interface DocumentCapabilities {
  read: boolean;
  search: boolean;
  outline: boolean;
  text_extract: boolean;
  edit: boolean;
  export: boolean;
}

export interface DocumentMetadata {
  title: string;
  mime_or_ext: string;
  size_bytes: number | null;
}

export interface DocOpenResponse {
  doc_id: number;
  file_id: string;
  uri: string;
  viewer_kind: string;
  capabilities: DocumentCapabilities;
  metadata: DocumentMetadata;
  fast_fingerprint: string;
  canonical_key: string | null;
  last_anchor: AnchorCoordinate | null;
  zoom_scale?: number;
  view_state?: Record<string, unknown> | null;
  open_ms: number;
}

export interface WorkspaceSessionState {
  open_uris: string[];
  active_uri: string | null;
}

export interface DocBookmarkItem {
  id: string;
  title: string;
  anchor: AnchorCoordinate;
  preview: string | null;
  stale: boolean;
  created_at: number;
}

export interface TextDocumentInfo {
  encoding: string;
  detected_encoding?: string;
  supported_encodings: string[];
  total_lines: number;
  indexing_complete: boolean;
  is_markdown: boolean;
  is_csv: boolean;
  file_size: number;
}

export interface TextLineSlice {
  line_number: number;
  byte_offset: number;
  text: string;
  truncated: boolean;
  total_line_bytes: number;
}

export interface TextViewportResponse {
  start_line: number;
  total_lines: number;
  indexing_complete: boolean;
  lines: TextLineSlice[];
}

export interface LogLevelCounts {
  error: number;
  warn: number;
  info: number;
  debug: number;
  other: number;
}

export type FilterCombineMode = 'all' | 'any';

export interface TextFilterQuery {
  include: string;
  exclude: string;
  include_terms?: string[];
  exclude_terms?: string[];
  include_mode?: FilterCombineMode;
  case_sensitive: boolean;
  use_regex: boolean;
  levels: string[];
  start_ts_ms?: number | null;
  end_ts_ms?: number | null;
  include_stack_traces?: boolean;
}

export interface TextFilterSummary {
  active: boolean;
  matched_lines: number;
  scanned_lines: number;
  level_counts: LogLevelCounts;
  truncated: boolean;
  attached_stack_lines?: number;
  scanning?: boolean;
}

export interface TextFilteredViewportResponse {
  start_index: number;
  total_matched: number;
  total_lines: number;
  lines: TextLineSlice[];
}

export type TailPollKind = 'unchanged' | 'appended' | 'truncated' | 'rotated';

export interface TextTailPollResponse {
  kind: TailPollKind;
  total_lines: number;
  added_lines: number;
  file_size: number;
  filtered_total_lines: number | null;
}

export interface TextTimestampJumpResponse {
  found: boolean;
  line_number: number;
  matched_timestamp: string | null;
  exact: boolean;
}

export interface MinimapBucket {
  start_line: number;
  error_count: number;
  warn_count: number;
  match_count: number;
}

export interface TextMinimapResponse {
  total_lines: number;
  buckets: MinimapBucket[];
  sampled: boolean;
  level_counts?: LogLevelCounts;
  has_timestamps?: boolean;
  has_stack_traces?: boolean;
}

export interface TimeHistogramBucket {
  start_ms: number;
  end_ms: number;
  label: string;
  start_line: number;
  total_count: number;
  error_count: number;
  warn_count: number;
}

export interface TextTimeHistogramResponse {
  has_timestamps: boolean;
  min_ms: number | null;
  max_ms: number | null;
  buckets: TimeHistogramBucket[];
  sampled: boolean;
  total_matched?: number;
  total_errors?: number;
  total_warns?: number;
  filtered?: boolean;
  peak_error_bucket_idx?: number | null;
  peak_total_bucket_idx?: number | null;
  largest_gap_start_idx?: number | null;
  largest_gap_end_idx?: number | null;
}

export type TextExcerptSource = 'filtered' | 'bookmarks' | 'bookmark_span';

export type TextExcerptFormat = 'plain' | 'markdown';

export interface ExcerptBookmarkMeta {
  line_number: number;
  note?: string | null;
  delta_label?: string | null;
}

export interface TextExcerptOptions {
  context_radius?: number;
  include_line_numbers?: boolean;
  format?: TextExcerptFormat;
  title?: string | null;
  bookmark_meta?: ExcerptBookmarkMeta[];
}

export interface TextExportExcerptResponse {
  content: string;
  line_count: number;
  redacted_count: number;
  truncated: boolean;
}

export interface TextSaveExcerptResponse {
  saved: boolean;
  line_count: number;
  redacted_count: number;
  truncated: boolean;
}

export type JsonLazyKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

export interface JsonLazyChild {
  key: string | null;
  index: number;
  kind: JsonLazyKind;
  start_byte: number;
  end_byte: number;
  preview: string;
}

export interface TextJsonChildrenResponse {
  container_kind: JsonLazyKind;
  start_byte: number;
  end_byte: number;
  offset: number;
  children: JsonLazyChild[];
  has_more: boolean;
  is_jsonl: boolean;
  error: string | null;
}

export interface TextJsonNodeSliceResponse {
  content: string;
  byte_len: number;
  truncated: boolean;
}

export interface RecentFileSummary {
  file_id: string;
  display_name: string;
  local_uri: string;
  mime_or_ext: string;
  file_size: number | null;
  last_opened_at: number;
}

export type EntitlementTier = 'free' | 'pro' | 'pro_ai_addon';

export interface EntitlementStatus {
  tier: EntitlementTier;
  offline_grace_active: boolean;
}

export interface AdSlotConfig {
  enabled: boolean;
  delay_ms: number;
  consent_required: boolean;
  payload_ready: boolean;
}

export interface AppErrorPayload {
  code: string;
  params: Record<string, unknown>;
  recoverable: boolean;
}

export interface ImageExifMetadata {
  orientation: number;
  camera_make: string | null;
  camera_model: string | null;
  date_time: string | null;
  exposure_time: string | null;
  f_number: string | null;
  iso: string | null;
  focal_length: string | null;
}

export interface ImageDocumentInfo {
  width: number;
  height: number;
  format: string;
  color_space: string;
  file_size: number;
  is_animated: boolean;
  is_svg: boolean;
  is_tiled: boolean;
  tile_size: number;
  tile_cols: number;
  tile_rows: number;
  preview_width: number;
  preview_height: number;
  exif: ImageExifMetadata;
}

export interface ImageSiblingItem {
  uri: string;
  display_name: string;
}

export interface EpubSpineItem {
  index: number;
  id: string;
  href: string;
  media_type: string;
}

export interface EpubTocItem {
  title: string;
  level: number;
  spine_index: number;
  fragment: string | null;
  href: string;
}

export interface EpubBookInfo {
  title: string;
  author: string;
  language: string;
  page_progression: string;
  spine_count: number;
  spine: EpubSpineItem[];
  toc: EpubTocItem[];
}

export interface EpubChapterContent {
  spine_index: number;
  title: string;
  href: string;
  html: string;
  prev_index: number | null;
  next_index: number | null;
}

export interface EpubResolvedLocation {
  spine_index: number;
  block_index: number;
}

export interface PluginStatus {
  plugin_id: string;
  installed: boolean;
  version: string | null;
  abi_version: number | null;
  policy: 'dynamic_download' | 'static_bundled' | 'host_native_bridge';
  entry_ready: boolean;
  sha256: string | null;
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

export interface GlobalHotkeyStatus {
  shortcut: string;
  enabled: boolean;
  registered: boolean;
  conflict: boolean;
  supported: boolean;
}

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

export type EngineEventPayload =
  | { event: 'hash_computed'; file_id: string; canonical_key: string }
  | { event: 'plugin_download_progress'; plugin_id: string; received_bytes: number; total_bytes: number | null }
  | { event: 'search_hit_batch'; request_id: number; doc_id: number; anchors: AnchorCoordinate[] }
  | { event: 'sync_handoff_received'; file_id: string; source_device: string }
  | { event: 'plugin_crashed'; plugin_id: string; doc_id: number }
  | { event: 'document_external_modified'; doc_id: number; uri: string }
  | { event: 'text_index_completed'; doc_id: number; total_lines: number }
  | {
      event: 'pdf_search_progress';
      request_id: number;
      doc_id: number;
      scanned_pages: number;
      total_pages: number;
      matches: PdfSearchMatch[];
      truncated: boolean;
      done: boolean;
    };
