import { invokeDesktopCommand, invokeDocumentAction } from '../../services/contractClient';
import type { TextSaveExcerptArgs, TextSaveExcerptResponse } from '../../generated/desktop/text';
import type { DocOpenResponse } from '../../generated/core';
import type { TailPollKind, TextDocumentInfo, TextLineSlice, TextTailPollResponse, TextViewportResponse } from '../../generated/text';

/** Compiled by tsc, never executed. A loosened contract makes @ts-expect-error fail. */
export function checkContractTypes(doc: DocOpenResponse): void {
  const viewport: Promise<TextViewportResponse> = invokeDocumentAction(1, 'text.read_viewport', {
    start_line: 0, line_count: 80, col_start: 0, max_cols: 240,
  });
  // @ts-expect-error the action name is a generated closed set
  invokeDocumentAction(1, 'text.readViewPort', {});
  // @ts-expect-error payload keys are the actual snake_case Rust wire names
  invokeDocumentAction(1, 'text.read_viewport', { startLine: 0, lineCount: 80 });
  // @ts-expect-error integer request fields cannot be strings
  invokeDocumentAction(1, 'text.read_viewport', { start_line: '0', line_count: 80, col_start: 0, max_cols: 240 });
  // @ts-expect-error the caller cannot choose an unrelated return type
  const wrong: Promise<string> = viewport;
  // @ts-expect-error zoom_scale is always serialized, not an optional UI hint
  const missingZoom: DocOpenResponse = { ...doc, zoom_scale: undefined };
  // @ts-expect-error view_state is explicitly nullable, not omitted from responses
  const missingState: DocOpenResponse = { ...doc, view_state: undefined };
  void wrong; void missingZoom; void missingState;
}

export function checkTextBaseContractTypes(info: TextDocumentInfo): void {
  const getInfo: Promise<TextDocumentInfo> = invokeDocumentAction(1, 'text.get_info', null);
  const encoding: Promise<TextDocumentInfo> = invokeDocumentAction(1, 'text.set_encoding', { encoding_name: 'UTF-8' });
  const context: Promise<TextLineSlice[]> = invokeDocumentAction(1, 'text.read_context_lines', {
    center_line: 0, before: 5, after: 5, col_start: 0, max_cols: 240,
  });
  const lines: Promise<TextLineSlice[]> = invokeDocumentAction(1, 'text.read_lines', { line_numbers: [0], col_start: 0, max_cols: 320 });
  const full: Promise<TextLineSlice | null> = invokeDocumentAction(1, 'text.read_full_line', { line_number: 0, max_bytes: 524288 });
  const tail: Promise<TextTailPollResponse> = invokeDocumentAction(1, 'text.poll_tail', null);
  const find: Promise<number | null> = invokeDocumentAction(1, 'text.find_next', { query: 'x', from_line: 0, backward: false, case_sensitive: false });
  const kinds: Record<TailPollKind, true> = { unchanged: true, appended: true, truncated: true, rotated: true };
  // @ts-expect-error canonical no-argument requests use null
  invokeDocumentAction(1, 'text.get_info', {});
  // @ts-expect-error set_encoding uses a Rust-owned field name
  invokeDocumentAction(1, 'text.set_encoding', { encodingName: 'UTF-8' });
  // @ts-expect-error context before/after are required fields
  invokeDocumentAction(1, 'text.read_context_lines', { center_line: 0, col_start: 0, max_cols: 240 });
  // @ts-expect-error selected line numbers must be numeric
  invokeDocumentAction(1, 'text.read_lines', { line_numbers: ['0'], col_start: 0, max_cols: 320 });
  // @ts-expect-error full-line reads may legitimately return null
  const fullNonNull: Promise<TextLineSlice> = full;
  // @ts-expect-error no match is null, not zero or a guaranteed line number
  const findNonNull: Promise<number> = find;
  // @ts-expect-error detected_encoding is always present in the actual response
  const optionalDetected: TextDocumentInfo = { ...info, detected_encoding: undefined };
  void getInfo; void encoding; void context; void lines; void tail; void kinds;
  void fullNonNull; void findNonNull; void optionalDetected;
}

export function checkInsightsContractTypes(): void {
  const search: Promise<null> = invokeDocumentAction(1, 'text.search', {});
  invokeDocumentAction(1, 'text.filter_apply', { query: { include: 'x', exclude: '', levels: [], case_sensitive: false, use_regex: false } });
  invokeDocumentAction(1, 'text.get_time_histogram', { bucket_count: 8, start_ts_ms: null });
  invokeDocumentAction(1, 'text.json_inspect_children', { start_byte: 0, end_byte: 0, preview_chars: null });
  invokeDocumentAction(1, 'text.build_excerpt', { source: 'bookmarks', max_lines: 10, options: { format: 'markdown' } });
  // @ts-expect-error default booleans may be omitted, but explicit null is not accepted by serde
  invokeDocumentAction(1, 'text.search', { use_regex: null });
  // @ts-expect-error filter include/exclude and flags are required
  invokeDocumentAction(1, 'text.filter_apply', { query: { include: 'x' } });
  // @ts-expect-error preview budget is numeric
  invokeDocumentAction(1, 'text.json_inspect_children', { start_byte: 0, end_byte: 0, preview_chars: '16' });
  // @ts-expect-error excerpt formats are generated enum variants
  invokeDocumentAction(1, 'text.build_excerpt', { source: 'bookmarks', max_lines: 10, options: { format: 'html' } });
  // @ts-expect-error search acknowledges null; results are delivered in events
  const hits: Promise<TextLineSlice[]> = search;
  void hits;
}

export function checkDesktopContractTypes(response: TextSaveExcerptResponse): void {
  const args: TextSaveExcerptArgs = { docId: 1, source: 'bookmarks', bookmarkLines: [0], sanitize: true, maxLines: 10000, defaultName: 'sample.log' };
  const result: Promise<TextSaveExcerptResponse> = invokeDesktopCommand('text_save_excerpt_file', args);
  invokeDesktopCommand('text_save_excerpt_file', { ...args, options: null });
  // @ts-expect-error command names are generated, not arbitrary strings
  invokeDesktopCommand('textSaveExcerptFile', args);
  // @ts-expect-error required shell arguments cannot be omitted even when the client has a default
  invokeDesktopCommand('text_save_excerpt_file', { docId: 1, source: 'bookmarks' });
  // @ts-expect-error shell field names remain camelCase
  invokeDesktopCommand('text_save_excerpt_file', { ...args, bookmark_lines: [0] });
  // @ts-expect-error null is not a valid boolean
  invokeDesktopCommand('text_save_excerpt_file', { ...args, sanitize: null });
  // @ts-expect-error callers cannot substitute an unrelated result type
  const wrongResult: Promise<boolean> = result;
  // @ts-expect-error response stats are always serialized, including cancellation
  const missingCount: TextSaveExcerptResponse = { ...response, line_count: undefined };
  void wrongResult; void missingCount;
}
