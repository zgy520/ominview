import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { docClient } from '../services/docClient';
import { pdfClient } from '../services/pdfClient';
import { textClient } from '../services/textClient';
import { invokeDesktopCommand } from '../services/contractClient';
import { DESKTOP_PDF_COMMANDS } from '../generated/desktop/pdf';
import { DESKTOP_COMMANDS } from '../generated/desktop/text';
import { startRustContractBridge, type RustContractBridge } from './support/rustContractBridge.mjs';

interface SaveProbe {
  output: string | null;
  source_unchanged: boolean;
  dialog: { default_name: string; markdown: boolean } | null;
}

describe('desktop excerpt save through the real client, Rust adapter and sandbox file writes', () => {
  let bridge: RustContractBridge;
  let docId: number;
  const requests: Array<{ command: string; args: unknown }> = [];
  const pick = (choice: string) => invoke('contract.pick_save_target', { choice });
  const inspect = () => invoke<SaveProbe>('contract.inspect_save');

  beforeAll(async () => { bridge = await startRustContractBridge('desktop'); }, 180_000);
  beforeEach(async () => {
    mockIPC((command, args) => {
      requests.push({ command, args });
      return bridge.request(command, args);
    });
    docId = (await docClient.docOpen(bridge.fixtures.logs)).doc_id;
    await pick('save');
    requests.length = 0;
  });
  afterEach(async () => {
    try { if (bridge && docId) await bridge.request('doc_close', { docId }); }
    finally { clearMocks(); }
  });
  afterAll(async () => { await bridge?.close(); });

  it('keeps flat camelCase arguments, client defaults, Unicode bytes and actual redaction counts', async () => {
    const response = await textClient.textSaveExcerptFile(docId, 'bookmarks', [0, 1], true, '导出.log');
    expect(requests).toEqual([{ command: 'text_save_excerpt_file', args: {
      docId, source: 'bookmarks', bookmarkLines: [0, 1], sanitize: true, defaultName: '导出.log', maxLines: 10000,
    } }]);
    expect(response).toEqual({ saved: true, line_count: 2, redacted_count: expect.any(Number), truncated: false });
    expect(response.redacted_count).toBeGreaterThan(0);
    const result = await inspect();
    expect(result).toMatchObject({ source_unchanged: true, dialog: { default_name: '导出.log', markdown: false } });
    expect(result.output).toContain('中文🙂');
    expect(result.output).not.toContain('abc12345');
  });

  it('forwards Markdown options and uses the existing blank-name and plain-name fallbacks', async () => {
    const options = { format: 'markdown' as const, title: '摘录报告', include_line_numbers: true,
      bookmark_meta: [{ line_number: 0, note: '中文 note', delta_label: null }] };
    const response = await textClient.textSaveExcerptFile(docId, 'bookmark_span', [0, 2], false, '  ', 100, options);
    expect(requests.at(-1)).toEqual({ command: 'text_save_excerpt_file', args: {
      docId, source: 'bookmark_span', bookmarkLines: [0, 2], sanitize: false, defaultName: '  ', maxLines: 100, options,
    } });
    expect(response).toMatchObject({ saved: true, line_count: 3, redacted_count: 0, truncated: false });
    const markdown = await inspect();
    expect(markdown.dialog).toEqual({ default_name: 'excerpt-report.md', markdown: true });
    expect(markdown.output).toContain('摘录报告');
    expect(markdown.output).toContain('中文 note');
    expect(markdown.output).toContain('abc12345');
    await pick('save');
    await textClient.textSaveExcerptFile(docId, 'bookmarks', [0], false, '');
    expect((await inspect()).dialog).toEqual({ default_name: 'excerpt.log', markdown: false });
  });

  it('preserves omitted/null options and the requested truncation budget', async () => {
    const omitted = await textClient.textSaveExcerptFile(docId, 'bookmarks', [0, 1], false, 'test.log', 1);
    const first = await inspect();
    expect(omitted).toEqual({ saved: true, line_count: 1, redacted_count: 0, truncated: true });
    await pick('save');
    const explicitNull = await invokeDesktopCommand(DESKTOP_COMMANDS.textSaveExcerpt, {
      docId, source: 'bookmarks', bookmarkLines: [0, 1], sanitize: false, defaultName: 'test.log', maxLines: 1, options: null,
    });
    expect(explicitNull).toEqual(omitted);
    expect(await inspect()).toEqual(first);
  });

  it('returns the complete zero response on dialog cancellation without writing a file', async () => {
    await pick('cancel');
    expect(await textClient.textSaveExcerptFile(docId, 'bookmarks', [0, 1], true, 'cancel.log', 1))
      .toEqual({ saved: false, line_count: 0, redacted_count: 0, truncated: false });
    expect(await inspect()).toEqual({ output: null, source_unchanged: true,
      dialog: { default_name: 'cancel.log', markdown: false } });
  });

  it('rejects selecting the source and leaves its actual bytes unchanged', async () => {
    await pick('source');
    await expect(textClient.textSaveExcerptFile(docId, 'bookmarks', [1], true, 'source.log'))
      .rejects.toMatchObject({ code: 'INTERNAL_ERROR', params: { detail: 'REFUSE_OVERWRITE_SOURCE' } });
    expect(await inspect()).toMatchObject({ output: null, source_unchanged: true });
  });

  it('propagates write/picker errors instead of a success response, and allows a later retry', async () => {
    for (const [choice, prefix] of [['write_error', 'write excerpt file:'], ['picker_error', 'save excerpt path:']]) {
      await pick(choice);
      await expect(textClient.textSaveExcerptFile(docId, 'bookmarks', [0], false, 'retry.log'))
        .rejects.toMatchObject({ code: 'INTERNAL_ERROR', params: { detail: expect.stringContaining(prefix) } });
      expect(await inspect()).toMatchObject({ output: null, source_unchanged: true });
    }
    await pick('save');
    expect(await textClient.textSaveExcerptFile(docId, 'bookmarks', [0], false, 'retry.log')).toMatchObject({ saved: true });
  });

  it('rejects malformed fields and extension options before opening the dialog', async () => {
    const base = { docId, source: 'bookmarks', bookmarkLines: [0], sanitize: false, maxLines: 10, defaultName: 'test.log' };
    const { docId: _docId, ...withoutDoc } = base;
    const { maxLines: _maxLines, ...withoutLimit } = base;
    for (const args of [
      { ...withoutDoc, doc_id: docId }, withoutLimit, { ...base, bookmarkLines: ['0'] },
      { ...base, sanitize: null }, { ...base, maxLines: -1 }, { ...base, defaultName: 12 },
      { ...base, source: 'invalid' }, { ...base, options: { format: 'html' } },
      { ...base, options: { include_line_numbers: null } },
    ]) {
      await expect(invoke('text_save_excerpt_file', args)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
      expect(await inspect()).toEqual({ output: null, source_unchanged: true, dialog: null });
    }
  });

  it('preserves the browser fallback without invoking the shell', async () => {
    clearMocks();
    requests.length = 0;
    const marker = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    try {
      expect(await textClient.textSaveExcerptFile(docId, 'bookmarks', [0], false, 'browser.log'))
        .toEqual({ saved: false, line_count: 0, redacted_count: 0, truncated: false });
      expect(requests).toEqual([]);
    } finally { if (marker) Object.defineProperty(window, '__TAURI_INTERNALS__', marker); }
  });
});

describe('desktop PDF attachment and print commands (M3) through pdfClient and real PDFium', () => {
  let bridge: RustContractBridge;
  let pdfDocId = 0;
  let restrictedDocId = 0;
  const requests: Array<{ command: string; args: unknown }> = [];

  beforeAll(async () => { bridge = await startRustContractBridge('desktop'); }, 180_000);
  beforeEach(async () => {
    mockIPC((command, args) => {
      requests.push({ command, args });
      return bridge.request(command, args);
    });
    pdfDocId = (await docClient.docOpen(bridge.fixtures.pdfAttachment)).doc_id;
    restrictedDocId = (await docClient.docOpen(bridge.fixtures.pdfPrintRestricted)).doc_id;
    await invoke('contract.pick_attachment_target', { choice: 'save' });
    await invoke('contract.pick_print_mode', { choice: 'print' });
    requests.length = 0;
  });
  afterEach(async () => {
    try {
      if (bridge && pdfDocId) await bridge.request('doc_close', { docId: pdfDocId });
      if (bridge && restrictedDocId) await bridge.request('doc_close', { docId: restrictedDocId });
    } finally {
      pdfDocId = 0;
      restrictedDocId = 0;
      clearMocks();
    }
  });
  afterAll(async () => { await bridge?.close(); });

  it('saves sanitized attachment bytes, honours dialog cancellation, and surfaces errors', async () => {
    expect(await pdfClient.pdfSaveAttachment(pdfDocId, 0)).toBe(true);
    expect(requests.at(-1)).toEqual({
      command: 'pdf_save_attachment',
      args: { docId: pdfDocId, index: 0 },
    });
    expect(await invoke('contract.inspect_attachment')).toMatchObject({
      output: 'invoice,amount\n中文-001,199.00\n',
      dialog: { safe_name: 'invoice.csv' },
    });

    await invoke('contract.pick_attachment_target', { choice: 'cancel' });
    expect(await pdfClient.pdfSaveAttachment(pdfDocId, 0)).toBe(false);
    expect(await invoke('contract.inspect_attachment')).toMatchObject({
      output: null,
      dialog: { safe_name: 'invoice.csv' },
    });

    for (const [choice, prefix] of [
      ['write_error', 'write attachment:'],
      ['picker_error', 'save attachment path:'],
    ]) {
      await invoke('contract.pick_attachment_target', { choice });
      await expect(pdfClient.pdfSaveAttachment(pdfDocId, 0)).rejects.toMatchObject({
        code: 'INTERNAL_ERROR',
        params: { detail: expect.stringContaining(prefix) },
      });
    }

    await expect(pdfClient.pdfSaveAttachment(pdfDocId, 99)).rejects.toMatchObject({
      code: 'INVALID_RESOURCE_URI',
    });
  });

  it('extracts attachment to a normalized file URI and cleans up temp dir on doc_close', async () => {
    const uri = await pdfClient.pdfOpenAttachment(pdfDocId, 0);
    expect(requests.at(-1)).toEqual({
      command: 'pdf_open_attachment',
      args: { docId: pdfDocId, index: 0 },
    });
    expect(uri).toMatch(/^file:\/\/\/.*invoice\.csv$/);
    const inspected = (await invoke('contract.inspect_attachment')) as {
      temp_entries: string[];
    };
    expect(inspected.temp_entries).toHaveLength(1);
    expect(inspected.temp_entries[0]).toMatch(new RegExp(`^pid-\\d+-doc-${pdfDocId}-att-0$`));

    await docClient.docClose(pdfDocId);
    pdfDocId = 0;
    expect(await invoke('contract.inspect_attachment')).toMatchObject({
      temp_entries: [],
    });
  });

  it('renders print raster via read_doc_asset, handles cancel/errors, and blocks print-restricted PDFs', async () => {
    const printed = await pdfClient.pdfPrintDocument(pdfDocId, 0);
    expect(requests.at(-1)).toEqual({
      command: 'pdf_print_document',
      args: { docId: pdfDocId, currentPage: 0 },
    });
    expect(printed).toEqual({ printed: true, pages_printed: 1, restricted: false });
    const inspectPrint = await invoke<{
      title: string;
      page_count: number;
      current_page: number;
      rendered: { width: number; height: number; bgra_len: number };
    }>('contract.inspect_print');
    expect(inspectPrint).toMatchObject({
      title: 'attachment.pdf',
      page_count: 1,
      current_page: 0,
    });
    expect(inspectPrint.rendered.width).toBeGreaterThan(0);
    expect(inspectPrint.rendered.height).toBeGreaterThan(0);
    expect(inspectPrint.rendered.bgra_len).toBe(
      inspectPrint.rendered.width * inspectPrint.rendered.height * 4,
    );

    await invoke('contract.pick_print_mode', { choice: 'cancel' });
    expect(await pdfClient.pdfPrintDocument(pdfDocId, 0)).toEqual({
      printed: false,
      pages_printed: 0,
      restricted: false,
    });

    await invoke('contract.pick_print_mode', { choice: 'print_error' });
    await expect(pdfClient.pdfPrintDocument(pdfDocId, 0)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      params: { detail: 'StartDocW failed' },
    });

    // Encrypted PDF without print permission returns restricted=true before opening print dialog.
    await invoke('contract.pick_print_mode', { choice: 'print' });
    expect(await pdfClient.pdfPrintDocument(restrictedDocId, 0)).toEqual({
      printed: false,
      pages_printed: 0,
      restricted: true,
    });
    expect(await invoke('contract.inspect_print')).toBeNull();
  });

  it('rejects malformed shell PDF requests and retains browser-only fallbacks', async () => {
    for (const [command, args] of [
      [DESKTOP_PDF_COMMANDS.saveAttachment, { doc_id: pdfDocId, index: 0 }],
      [DESKTOP_PDF_COMMANDS.openAttachment, { docId: pdfDocId, index: -1 }],
      [DESKTOP_PDF_COMMANDS.printDocument, { docId: pdfDocId, current_page: 0 }],
      [DESKTOP_PDF_COMMANDS.printDocument, { docId: pdfDocId }],
    ] as const) {
      await expect(invoke(command, args)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    }

    clearMocks();
    requests.length = 0;
    const marker = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    try {
      expect(await pdfClient.pdfSaveAttachment(1, 0)).toBe(false);
      expect(await pdfClient.pdfOpenAttachment(1, 0)).toBeNull();
      expect(await pdfClient.pdfPrintDocument(1, 0)).toEqual({
        printed: false,
        pages_printed: 0,
        restricted: false,
      });
      expect(requests).toEqual([]);
    } finally {
      if (marker) Object.defineProperty(window, '__TAURI_INTERNALS__', marker);
    }
  });
});
