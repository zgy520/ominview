import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { docClient } from '../services/docClient';
import { textClient } from '../services/textClient';
import { invokeDesktopCommand } from '../services/contractClient';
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
    const marker = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    try {
      expect(await textClient.textSaveExcerptFile(docId, 'bookmarks', [0], false, 'browser.log'))
        .toEqual({ saved: false, line_count: 0, redacted_count: 0, truncated: false });
      expect(requests).toEqual([]);
    } finally { if (marker) Object.defineProperty(window, '__TAURI_INTERNALS__', marker); }
  });
});
