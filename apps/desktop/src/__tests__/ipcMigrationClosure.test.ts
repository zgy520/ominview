import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import {
  buildEpubChapterPartUrl,
  buildImageAssetUrl,
  buildMarkdownHtmlUrl,
  buildMarkdownLocalImageUrl,
  buildOfficeDocxHtmlUrl,
  buildOfficeMediaAssetUrl,
  buildPdfPageAssetUrl,
  epubResourceCspSource,
  rewriteEpubResourceUrls,
} from '../services/assets';
import { docClient } from '../services/docClient';
import { epubClient } from '../services/epubClient';
import { isWindowsWebViewOrigin } from '../services/transport';
import { isAppError, isErrorCode, normalizeAppError } from '../utils/appError';
import { startRustContractBridge, type RustContractBridge } from './support/rustContractBridge.mjs';

interface AssetProbeResult {
  matched: boolean;
  ok?: boolean;
  mime?: string;
  byteLen?: number;
  text?: string;
  magicHex?: string;
  error?: unknown;
}

function readAsset(urlStr: string): Promise<AssetProbeResult> {
  const parsed = new URL(urlStr);
  const query = parsed.search.startsWith('?') ? parsed.search.slice(1) : null;
  if (urlStr.startsWith('omniview-epub://') || urlStr.includes('omniview-epub.localhost')) {
    return invoke<AssetProbeResult>('contract.read_epub_asset_path', {
      path: parsed.pathname,
      query,
    });
  }
  return invoke<AssetProbeResult>('contract.read_asset_uri', {
    path: parsed.pathname,
    query,
  });
}

describe('IPC migration closure: error normalization & asset/binary route boundaries (M12)', () => {
  let bridge: RustContractBridge;
  let fixtures: Record<string, string>;

  beforeAll(async () => {
    bridge = await startRustContractBridge();
    fixtures = bridge.fixtures;
  }, 180_000);

  beforeEach(() => {
    mockIPC((command, args) => bridge.request(command, args));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      const res = await readAsset(urlStr);
      if (!res.matched || !res.ok) {
        return new Response('', { status: 404 });
      }
      return new Response(res.text ?? '', {
        status: 200,
        headers: { 'Content-Type': res.mime ?? 'application/octet-stream' },
      });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearMocks();
  });

  afterAll(async () => {
    await bridge?.close();
  });

  it('distinguishes real structured Rust AppError payloads from JS/malformed exceptions', async () => {
    // 1. Real Rust errors from engine
    const notFound = await docClient
      .docOpen('file:///Z:/definitely-missing-omniview-closure.txt')
      .catch((e) => e);
    expect(isAppError(notFound)).toBe(true);
    expect(normalizeAppError(notFound)).toEqual({
      code: 'FILE_NOT_FOUND',
      params: expect.any(Object),
      recoverable: true,
    });

    const badScheme = await docClient.docOpen('ftp://example.com/file.txt').catch((e) => e);
    expect(isAppError(badScheme)).toBe(true);
    expect(normalizeAppError(badScheme).code).toBe('UNSUPPORTED_URI_SCHEME');

    const corrupted = await docClient.docOpen(fixtures.officeCorruptedXlsx).catch((e) => e);
    expect(isAppError(corrupted)).toBe(true);
    expect(normalizeAppError(corrupted).code).toBe('CORRUPTED_DOCUMENT');

    // 2. Non-Rust JS / transport exceptions normalize safely without fabricating invalid error codes
    expect(isAppError(new Error('network reset'))).toBe(false);
    expect(normalizeAppError(new Error('network reset'))).toEqual({
      code: 'INTERNAL_ERROR',
      params: { detail: 'network reset' },
      recoverable: true,
    });
    expect(normalizeAppError(new Error('UNSUPPORTED_URI_SCHEME'))).toEqual({
      code: 'UNSUPPORTED_URI_SCHEME',
      params: {},
      recoverable: true,
    });
    expect(isAppError({ code: 'UNKNOWN_INVENTED_CODE', params: {}, recoverable: true })).toBe(false);
    expect(normalizeAppError({ code: 'UNKNOWN_INVENTED_CODE', params: {}, recoverable: true }).code).toBe(
      'INTERNAL_ERROR',
    );
    expect(normalizeAppError('plain string failure', 'PERMISSION_DENIED')).toEqual({
      code: 'PERMISSION_DENIED',
      params: { detail: 'plain string failure' },
      recoverable: true,
    });
    expect(
      normalizeAppError({ code: 'INTERNAL_ERROR', params: 'non-object', recoverable: false }),
    ).toEqual({
      code: 'INTERNAL_ERROR',
      params: { detail: 'non-object' },
      recoverable: false,
    });
    expect(isErrorCode('FILE_NOT_FOUND')).toBe(true);
    expect(isErrorCode('RANDOM_STRING')).toBe(false);
  });

  it('routes Markdown sanitized HTML, relative images (?up=N & %25), cancellation, and path safety via engine.read_asset_uri', async () => {
    const doc = await docClient.docOpen(fixtures.markdownDoc);

    // Pre-cancelled Markdown HTML request respects ?req= query parameter before cache population,
    // and never poisons the subsequent uncancelled render.
    await docClient.requestCancel(4242);
    const cancelledHtml = await readAsset(buildMarkdownHtmlUrl(doc.doc_id, 4242));
    expect(cancelledHtml).toMatchObject({ matched: true, ok: false });

    const htmlRes = await readAsset(buildMarkdownHtmlUrl(doc.doc_id, 0));
    expect(htmlRes).toMatchObject({ matched: true, ok: true });
    expect(htmlRes.mime).toMatch(/^text\/html/);
    expect(htmlRes.text).toContain('Title');
    expect(htmlRes.text).not.toContain('<script>');
    expect(htmlRes.text).toContain('omniview-md-rel://');

    const parentUrl = buildMarkdownLocalImageUrl(doc.doc_id, 'omniview-md-rel://../parent.png');
    expect(parentUrl).toContain('?up=1');
    const parentImg = await readAsset(parentUrl);
    expect(parentImg).toMatchObject({
      matched: true,
      ok: true,
      mime: 'image/png',
      magicHex: '89504e47',
    });

    const pctUrl = buildMarkdownLocalImageUrl(doc.doc_id, 'omniview-md-rel://../100%.png');
    expect(pctUrl).toContain('/100%25.png?up=1');
    const pctImg = await readAsset(pctUrl);
    expect(pctImg).toMatchObject({
      matched: true,
      ok: true,
      mime: 'image/png',
      magicHex: '89504e47',
    });

    const missingImg = await readAsset(
      buildMarkdownLocalImageUrl(doc.doc_id, 'omniview-md-rel://../missing.png'),
    );
    expect(missingImg).toMatchObject({ matched: true, ok: false });
    expect(normalizeAppError(missingImg.error).code).toBe('FILE_NOT_FOUND');

    // Cross-kind route must be rejected by viewer_kind guard
    const wrongKind = await readAsset(buildImageAssetUrl(doc.doc_id, 'raw'));
    expect(wrongKind).toMatchObject({ matched: true, ok: false });
    expect(normalizeAppError(wrongKind.error).code).toBe('UNSUPPORTED_FORMAT');

    await docClient.docClose(doc.doc_id);
  });

  it('verifies image, PDF query params/crop, Office media, and EPUB body/CSS asset protocols end-to-end', async () => {
    const imgDoc = await docClient.docOpen(fixtures.imagePng);
    const imgRaw = await readAsset(buildImageAssetUrl(imgDoc.doc_id, 'raw'));
    expect(imgRaw).toMatchObject({
      matched: true,
      ok: true,
      mime: 'image/png',
      magicHex: '89504e47',
    });
    await docClient.docClose(imgDoc.doc_id);

    const docx = await docClient.docOpen(fixtures.officeDocx);
    await docClient.requestCancel(5151);
    const cancelledDocx = await readAsset(buildOfficeDocxHtmlUrl(docx.doc_id, 5151));
    expect(cancelledDocx).toMatchObject({ matched: true, ok: false });

    const docxHtmlUrl = buildOfficeDocxHtmlUrl(docx.doc_id);
    expect(docxHtmlUrl).toMatch(new RegExp(`/office/${docx.doc_id}/docx-html\\?s=`));
    const docxHtml = await readAsset(docxHtmlUrl);
    expect(docxHtml).toMatchObject({
      matched: true,
      ok: true,
      mime: 'text/html; charset=utf-8',
    });
    expect(docxHtml.text).toContain('<h1 id="ov-p-0">Overview</h1>');

    const mediaUrl = buildOfficeMediaAssetUrl(docx.doc_id, 'img_rIdImg1');
    expect(mediaUrl).toMatch(new RegExp(`/office/${docx.doc_id}/media/img_rIdImg1\\?s=`));
    const docxMedia = await readAsset(mediaUrl);
    expect(docxMedia).toMatchObject({
      matched: true,
      ok: true,
      mime: 'image/png',
      magicHex: '89504e47',
    });
    await docClient.docClose(docx.doc_id);

    const epub = await docClient.docOpen(fixtures.epubRich);
    const ch = await epubClient.epubReadChapter(epub.doc_id, 0);
    expect(ch.html).toContain('Hello needle');
    expect(ch.html).not.toContain('<script>');
    expect(ch.css).toContain('text-indent');
    const bodyAsset = await readAsset(buildEpubChapterPartUrl(epub.doc_id, 'OEBPS/ch0.xhtml', 'body'));
    expect(bodyAsset).toMatchObject({ matched: true, ok: true });
    expect(bodyAsset.mime).toMatch(/^text\/html/);
    expect(rewriteEpubResourceUrls('<img src="omniview-epub://res/OEBPS/cover.png">', epub.doc_id)).toContain(
      `/${epub.doc_id}/OEBPS/cover.png`,
    );
    expect(epubResourceCspSource(epub.doc_id)).toBe(
      isWindowsWebViewOrigin() ? `http://omniview-epub.localhost/${epub.doc_id}/` : 'omniview-epub:',
    );
    await docClient.docClose(epub.doc_id);

    if (fixtures.pdfRich) {
      const pdf = await docClient.docOpen(fixtures.pdfRich);
      const pdfUrl = buildPdfPageAssetUrl(pdf.doc_id, 0, 1.5, 99, {
        rotation: 90,
        crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 },
        priority: 'low',
      });
      expect(pdfUrl).toContain('scale=1.50');
      expect(pdfUrl).toContain('rot=90');
      expect(pdfUrl).toContain('cx=0.1000&cy=0.2000&cw=0.5000&ch=0.6000');
      expect(pdfUrl).toContain('pri=low&req=99');
      const pdfPage = await readAsset(pdfUrl);
      expect(pdfPage).toMatchObject({ matched: true, ok: true });
      expect(['image/png', 'image/jpeg']).toContain(pdfPage.mime);
      expect(pdfPage.byteLen).toBeGreaterThan(32);
      await docClient.docClose(pdf.doc_id);
    }
  });
});
