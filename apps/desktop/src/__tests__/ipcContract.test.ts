import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { docClient } from '../services/docClient';
import { textClient } from '../services/textClient';
import { invokeDocumentAction } from '../services/contractClient';
import { samples } from '../generated/fixtures';
import type { TextViewportResponse } from '../generated/text';
import { startRustContractBridge, type RustContractBridge } from './support/rustContractBridge.mjs';

describe('Rust-owned IPC contracts through the real clients and headless engine', () => {
  let bridge: RustContractBridge;
  let fixtures: Record<string, string>;
  const requests: Array<{ command: string; args: unknown }> = [];

  beforeAll(async () => {
    bridge = await startRustContractBridge();
    fixtures = bridge.fixtures;
  }, 180_000);

  beforeEach(() => {
    requests.length = 0;
    // Only replace Tauri transport, never docClient/textClient/engineClient business methods.
    mockIPC((command, args) => {
      requests.push({ command, args });
      return bridge.request(command, args);
    });
  });
  afterEach(() => clearMocks());
  afterAll(async () => {
    await bridge?.close();
  });

  it('opens a document and reads Unicode lines with the real request names and byte offsets', async () => {
    const doc = await docClient.docOpen(fixtures.unicode);
    expect(requests[0]).toEqual({ command: 'doc_open', args: { uri: fixtures.unicode } });
    expect(doc).toMatchObject({ viewer_kind: 'text', zoom_scale: 1, view_state: null, last_anchor: null });
    expect(doc.metadata.size_bytes).toBe(20);
    const viewport = await textClient.textReadViewport(doc.doc_id, 0, 3);
    expect(requests[1]).toEqual({ command: 'doc_invoke', args: {
      docId: doc.doc_id, action: 'text.read_viewport', requestId: 0,
      payload: { start_line: 0, line_count: 3, col_start: 0, max_cols: 240 },
    } });
    expect(viewport.lines.map(l => l.text)).toEqual(['alpha', '中文🙂', 'end']);
    expect(viewport.lines.map(l => l.byte_offset)).toEqual([0, 6, 17]);
    expect(viewport.lines.map(l => l.line_number)).toEqual([0, 1, 2]);
    expect(viewport.indexing_complete).toBe(true);
    await docClient.docClose(doc.doc_id);
  });

  it('uses the generated action map with explicit column windows and request IDs', async () => {
    const doc = await docClient.docOpen(fixtures.unicode);
    const viewport = await invokeDocumentAction(doc.doc_id, 'text.read_viewport', {
      start_line: 0, line_count: 1, col_start: 1, max_cols: 2,
    }, 1234);
    expect(requests.at(-1)).toMatchObject({ args: { requestId: 1234, payload: { col_start: 1, max_cols: 2 } } });
    // The engine clamps max_cols to at least 16; col_start still selects the suffix.
    expect(viewport.lines[0]).toMatchObject({ text: 'lpha', truncated: false });
    await docClient.docClose(doc.doc_id);
  });

  it('covers serde request defaults independently of frontend defaults and keeps paging bounded', async () => {
    const doc = await docClient.docOpen(fixtures.long);
    const viewport = await invoke<TextViewportResponse>('doc_invoke', {
      docId: doc.doc_id, action: 'text.read_viewport', payload: { start_line: 0, line_count: 1 },
    });
    expect(viewport.lines[0].text).toHaveLength(4096);
    expect(viewport.lines[0].truncated).toBe(true);
    const capped = await textClient.textReadViewport(doc.doc_id, 0, 1000);
    expect(capped.lines).toHaveLength(500);
    await docClient.docClose(doc.doc_id);
  });

  it('returns an empty viewport for an empty document', async () => {
    const doc = await docClient.docOpen(fixtures.empty);
    const viewport = await textClient.textReadViewport(doc.doc_id, 0, 80);
    expect(doc.metadata.size_bytes).toBe(0);
    expect(viewport.lines.every(line => line.text === '')).toBe(true);
    expect(viewport.total_lines).toBeLessThanOrEqual(1);
    await docClient.docClose(doc.doc_id);
  });

  it('rejects misspelled payload fields, wrong numeric types, negative values and unknown actions', async () => {
    const doc = await docClient.docOpen(fixtures.unicode);
    for (const payload of [
      { startLine: 0, line_count: 1 },
      { start_line: '0', line_count: 1 },
      { start_line: -1, line_count: 1 },
      { start_line: 0.5, line_count: 1 },
      null,
    ]) {
      await expect(invoke('doc_invoke', { docId: doc.doc_id, action: 'text.read_viewport', payload }))
        .rejects.toMatchObject({ code: 'INTERNAL_ERROR', recoverable: false });
    }
    await expect(invoke('doc_invoke', { docId: doc.doc_id, action: 'text.nonexistent', payload: {} }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT', recoverable: true });
    await expect(invoke('doc_invoke', { doc_id: doc.doc_id, action: 'text.read_viewport', payload: {} }))
      .rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    await docClient.docClose(doc.doc_id);
  });

  it('preserves structured open errors rather than returning a success-shaped mock', async () => {
    await expect(docClient.docOpen('not-a-resource-uri')).rejects.toMatchObject({ code: 'INVALID_RESOURCE_URI', recoverable: true });
    await expect(docClient.docOpen(`${fixtures.unicode}.missing`)).rejects.toMatchObject({ code: 'FILE_NOT_FOUND', recoverable: true });
    await expect(invoke('doc_open', { uri: 42 })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('checks Rust-serialized nullable, enum and JSON fixtures against generated types', () => {
    expect(samples.documents[0]).toMatchObject({ canonical_key: null, last_anchor: null, view_state: null, zoom_scale: 1 });
    expect(samples.documents[1].metadata.size_bytes).toBe(Number.MAX_SAFE_INTEGER);
    expect(new Set(samples.anchors.map(a => a.kind))).toEqual(new Set([
      'text_byte_range', 'pdf_page_rect', 'epub_cfi', 'spreadsheet_cell',
      'office_paragraph', 'media_timestamp', 'web_selection', 'custom',
    ]));
    expect(samples.anchors[0]).toHaveProperty('line_hint', null);
    expect(samples.anchors[1]).toHaveProperty('line_hint', 1);
    expect(samples.error.code).toBe('INVALID_RESOURCE_URI');
    // The existing number-based wire cannot promise precision beyond this boundary.
    expect(BigInt(JSON.parse(samples.oversizedU64Json))).not.toBe(BigInt(samples.oversizedU64Json));
  });

  it('narrows arbitrary JSON reading state at the real doc client boundary', async () => {
    for (const state of [null, false, 1, 'text', [], { viewMode: 'source' }]) {
      mockIPC(() => ({ ...samples.documents[0], view_state: state }));
      const doc = await docClient.docOpen(fixtures.unicode);
      expect(doc.view_state).toEqual(state !== null && typeof state === 'object' && !Array.isArray(state) ? state : null);
    }
  });
});
