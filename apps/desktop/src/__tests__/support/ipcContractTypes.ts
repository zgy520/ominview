import { invokeDocumentAction } from '../../services/contractClient';
import type { DocOpenResponse } from '../../generated/core';
import type { TextViewportResponse } from '../../generated/text';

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
