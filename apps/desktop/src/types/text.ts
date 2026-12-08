import type { ContentWidthMode } from './core';

export type TextViewMode =
  | 'source'
  | 'markdown'
  | 'csv_table'
  | 'json_tree'
  | 'ignore_rules'
  | 'config_view'
  | 'xml_tree'
  | 'prose_reader';

export type MarkdownWidthMode = ContentWidthMode;

export interface TabViewState {
  startLine: number;
  colStart: number;
  wrap: boolean;
  fontSize: number;
  viewMode: TextViewMode;
  encodingOverride?: string | null;
  foldAllStacks?: boolean;
  collapsedStackHeads?: number[];
  expandedStackHeads?: number[];
  highlightRules?: Array<{
    id: string;
    pattern: string;
    slot: 0 | 1 | 2 | 3 | 4;
    enabled: boolean;
    caseSensitive: boolean;
  }>;
  searchOpen?: boolean;
  searchMode?: 'find' | 'filter';
  searchQuery?: string;
  excludeQuery?: string;
  includeChips?: Array<{ id: string; term: string; enabled: boolean }>;
  excludeChips?: Array<{ id: string; term: string; enabled: boolean }>;
  includeMode?: 'all' | 'any';
  selectedLevels?: string[];
  includeStackTraces?: boolean;
  caseSensitive?: boolean;
  useRegex?: boolean;
  selectedTimeRange?: { startMs: number; endMs: number } | null;
  histogramZoomStack?: Array<{ startMs: number; endMs: number }>;
  histogramOpen?: boolean;
  bookmarksOpen?: boolean;
  resultsDrawerOpen?: boolean;
  filterStartIndex?: number;
  focusedLineNumber?: number | null;
  tailEnabled?: boolean;
  forceLogMode?: boolean;
  mdTocOpen?: boolean;
  mdWidthMode?: MarkdownWidthMode;
  /** Exact rendered-Markdown position; `startLine` holds the shared source line. */
  mdReaderAnchor?: {
    line: number;
    nth: number;
    ratio: number;
    topLine: number;
  };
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
  /**
   * Present only when the request passed `preview_chars`: `true` when `preview` is a strict
   * prefix of the value. Legacy responses omit it and mark cuts with a trailing `…` instead.
   */
  preview_truncated?: boolean | null;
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
