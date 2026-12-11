import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { docClient } from '../services/docClient';
import { pdfClient } from '../services/pdfClient';
import { invokeDocumentAction } from '../services/contractClient';
import { samples } from '../generated/fixtures';
import { startRustContractBridge, type RustContractBridge } from './support/rustContractBridge.mjs';

describe('Rust-owned PDF base IPC contracts (M1) through pdfClient and real PDFium', () => {
  let bridge: RustContractBridge;
  let fixtures: Record<string, string>;
  const requests: Array<{ command: string; args: unknown }> = [];

  beforeAll(async () => {
    bridge = await startRustContractBridge();
    fixtures = bridge.fixtures;
  }, 180_000);

  beforeEach(() => {
    requests.length = 0;
    mockIPC((command, args) => {
      requests.push({ command, args });
      return bridge.request(command, args);
    });
  });
  afterEach(() => clearMocks());
  afterAll(async () => {
    await bridge?.close();
  });

  it('opens a rich PDF with real PDFium and returns normalized metadata, labels, outlines and attachments', async () => {
    const doc = await docClient.docOpen(fixtures.pdfRich);
    expect(doc.viewer_kind).toBe('pdf');
    const info = await pdfClient.pdfGetInfo(doc.doc_id);
    expect(requests.at(-1)).toEqual({
      command: 'doc_invoke',
      args: { docId: doc.doc_id, action: 'pdf.get_info', payload: null, requestId: 0 },
    });
    expect(info.plugin_installed).toBe(true);
    expect(info.password_required).toBe(false);
    expect(info.page_count).toBe(3);
    expect(info.pages.map((p) => p.label)).toEqual(['i', 'ii', '1']);
    expect(info.outline).toHaveLength(2);
    expect(info.outline[0]).toEqual({
      title: 'No Destination',
      level: 1,
      page_index: null,
      target_y: null,
    });
    expect(info.outline[1]).toMatchObject({
      title: 'Page 2 Target',
      level: 1,
      page_index: 1,
    });
    expect(info.outline[1].target_y).not.toBeNull();
    expect(info.metadata).toMatchObject({
      title: 'Contract Rich PDF',
      author: 'OmniView QA',
      subject: 'M1 Contract',
      creator: 'OmniView',
      encrypted: false,
    });
    expect(info.attachments).toEqual([
      { index: 0, name: 'note.txt', size_bytes: 5, modified_date: null },
    ]);
    await docClient.docClose(doc.doc_id);
  });

  it('enforces password gate and unlocks encrypted PDFs cleanly', async () => {
    const doc = await docClient.docOpen(fixtures.pdfEncrypted);
    const locked = await pdfClient.pdfGetInfo(doc.doc_id);
    expect(locked.plugin_installed).toBe(true);
    expect(locked.password_required).toBe(true);
    expect(locked.page_count).toBe(0);
    expect(locked.pages).toEqual([]);
    expect(locked.outline).toEqual([]);

    await expect(pdfClient.pdfUnlock(doc.doc_id, 'wrong-password')).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      params: { uri: 'pdf_password_incorrect' },
    });
    expect(requests.at(-1)).toEqual({
      command: 'doc_invoke',
      args: { docId: doc.doc_id, action: 'pdf.unlock', payload: { password: 'wrong-password' }, requestId: 0 },
    });

    const unlocked = await pdfClient.pdfUnlock(doc.doc_id, 'omniview');
    expect(unlocked.password_required).toBe(false);
    expect(unlocked.page_count).toBe(1);
    const spans = await pdfClient.pdfGetPageText(doc.doc_id, 0);
    expect(spans.map((s) => s.text).join(' ')).toContain('Unlocked OmniView Encrypted PDF Page 1');
    await docClient.docClose(doc.doc_id);
  });

  it('reads page text (rotated and blank), content box, links and annotations accurately', async () => {
    const doc = await docClient.docOpen(fixtures.pdfRich);

    const p0Spans = await pdfClient.pdfGetPageText(doc.doc_id, 0);
    expect(requests.at(-1)).toEqual({
      command: 'doc_invoke',
      args: { docId: doc.doc_id, action: 'pdf.get_page_text', payload: { page_index: 0 }, requestId: 0 },
    });
    expect(p0Spans.map((s) => s.text).join(' ')).toContain('Page One Link');
    expect(p0Spans.every((s) => s.angle_deg === 0)).toBe(true);

    const p1Spans = await pdfClient.pdfGetPageText(doc.doc_id, 1);
    expect(p1Spans.map((s) => s.text).join(' ')).toContain('Rotated Page Two');
    expect(p1Spans.some((s) => s.angle_deg === 90)).toBe(true);

    expect(await pdfClient.pdfGetPageText(doc.doc_id, 2)).toEqual([]);
    await expect(pdfClient.pdfGetPageText(doc.doc_id, 99)).rejects.toMatchObject({
      code: 'INVALID_RESOURCE_URI',
    });

    const box1 = await pdfClient.pdfGetPageContentBox(doc.doc_id, 1);
    expect(requests.at(-1)).toEqual({
      command: 'doc_invoke',
      args: { docId: doc.doc_id, action: 'pdf.get_page_content_box', payload: { page_index: 1 }, requestId: 0 },
    });
    expect(box1.w).toBeLessThan(0.95);
    expect(box1.h).toBeLessThan(0.95);
    expect(await pdfClient.pdfGetPageContentBox(doc.doc_id, 2)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    await expect(pdfClient.pdfGetPageContentBox(doc.doc_id, 99)).rejects.toMatchObject({
      code: 'INVALID_RESOURCE_URI',
    });

    const links0 = await pdfClient.pdfGetPageLinks(doc.doc_id, 0);
    expect(requests.at(-1)).toEqual({
      command: 'doc_invoke',
      args: { docId: doc.doc_id, action: 'pdf.get_page_links', payload: { page_index: 0 }, requestId: 0 },
    });
    expect(links0).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: expect.objectContaining({ target_kind: 'internal_page', page_index: 1 }),
        }),
        expect.objectContaining({
          target: { target_kind: 'external_uri', uri: 'https://example.com/omniview' },
        }),
      ]),
    );
    expect(await pdfClient.pdfGetPageLinks(doc.doc_id, 2)).toEqual([]);

    const annots0 = await pdfClient.pdfGetPageAnnotations(doc.doc_id, 0);
    expect(requests.at(-1)).toEqual({
      command: 'doc_invoke',
      args: { docId: doc.doc_id, action: 'pdf.get_page_annotations', payload: { page_index: 0 }, requestId: 0 },
    });
    expect(annots0).toEqual([
      expect.objectContaining({
        kind: 'note',
        contents: 'Check proof',
        author: 'Alice',
        modified_date: 'D:20260501120000Z',
      }),
    ]);
    expect(await pdfClient.pdfGetPageAnnotations(doc.doc_id, 2)).toEqual([]);

    const allAnnots = await pdfClient.pdfListAllAnnotations(doc.doc_id, 4201);
    expect(requests.at(-1)).toEqual({
      command: 'doc_invoke',
      args: { docId: doc.doc_id, action: 'pdf.list_all_annotations', payload: null, requestId: 4201 },
    });
    expect(allAnnots).toEqual([
      expect.objectContaining({
        page_index: 0,
        annot_index: 0,
        kind: 'note',
        contents: 'Check proof',
        author: 'Alice',
        modified_date: 'D:20260501120000Z',
      }),
    ]);

    // Pre-cancelled request ID short-circuits list_all_annotations without scanning pages.
    await docClient.requestCancel(4202);
    expect(await pdfClient.pdfListAllAnnotations(doc.doc_id, 4202)).toEqual([]);
    await docClient.docClose(doc.doc_id);
  });

  it('handles prefetch short-circuit, serde defaults, malformed requests and Rust fixtures', async () => {
    const doc = await docClient.docOpen(fixtures.pdfRich);

    const beforeCount = requests.length;
    await pdfClient.pdfPrefetchPages(doc.doc_id, [], 1.5);
    expect(requests.length).toBe(beforeCount);

    await pdfClient.pdfPrefetchPages(doc.doc_id, [0, 1], 1.5, 90);
    expect(requests.at(-1)).toEqual({
      command: 'doc_invoke',
      args: {
        docId: doc.doc_id,
        action: 'pdf.prefetch_pages',
        payload: { page_indices: [0, 1], scale: 1.5, rotation_deg: 90 },
        requestId: 0,
      },
    });

    // Omitted rotation_deg defaults to 0 on the Rust side.
    expect(
      await invokeDocumentAction(doc.doc_id, 'pdf.prefetch_pages', {
        page_indices: [0],
        scale: 1.0,
      }),
    ).toBeNull();

    for (const [action, payload] of [
      ['pdf.unlock', {}],
      ['pdf.unlock', { password: null }],
      ['pdf.prefetch_pages', { page_indices: [0], scale: 1.0, rotation_deg: null }],
      ['pdf.get_page_text', { pageIndex: 0 }],
      ['pdf.get_page_content_box', { page_index: -1 }],
      ['pdf.get_page_links', { page_index: '0' }],
      ['pdf.get_page_annotations', {}],
    ] as const) {
      await expect(
        invoke('doc_invoke', { docId: doc.doc_id, action, payload }),
      ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', recoverable: false });
    }

    expect(samples.pdfInfo.outline[0]).toEqual({
      title: '封面',
      level: 0,
      page_index: null,
      target_y: null,
    });
    expect(samples.pdfLinks[0]).not.toHaveProperty('label');
    expect(samples.pdfLinks[1].label).toBe('外链');
    expect(samples.pdfAnnotations[0].modified_date).toBeNull();
    expect(samples.pdfTextSpans[0].angle_deg).toBe(0);

    await docClient.docClose(doc.doc_id);
  });

  it('retains browser-only fallbacks without invoking Tauri commands', async () => {
    clearMocks();
    const marker = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    try {
      expect(await pdfClient.pdfPrefetchPages(1, [0, 1], 1.5)).toBeUndefined();
      expect(await pdfClient.pdfGetPageContentBox(1, 0)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
      expect(await pdfClient.pdfGetPageLinks(1, 0)).toEqual([]);
      expect(await pdfClient.pdfGetPageAnnotations(1, 0)).toEqual([]);
      expect(await pdfClient.pdfListAllAnnotations(1, 10)).toEqual([]);
      expect(requests).toEqual([]);
    } finally {
      if (marker) Object.defineProperty(window, '__TAURI_INTERNALS__', marker);
    }
  });
});
