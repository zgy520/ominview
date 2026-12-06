import { invoke } from '@tauri-apps/api/core';
import type {
  PdfContentBox,
  PdfDocumentAnnotationItem,
  PdfDocumentInfo,
  PdfPageAnnotation,
  PdfPageLink,
  PdfPrintResult,
  PdfSearchResponse,
  PdfTextSpan,
} from '../types/pdf';
import { docClient } from './docClient';
import { isTauriRuntime } from './transport';

export const pdfClient = {
  async pdfGetInfo(docId: number): Promise<PdfDocumentInfo> {
    return docClient.docInvoke<PdfDocumentInfo>(docId, 'pdf.get_info');
  },

  async pdfUnlock(docId: number, password: string): Promise<PdfDocumentInfo> {
    return docClient.docInvoke<PdfDocumentInfo>(docId, 'pdf.unlock', { password });
  },

  async pdfPrefetchPages(
    docId: number,
    pageIndices: number[],
    scale: number,
    rotationDeg = 0,
  ): Promise<void> {
    if (!isTauriRuntime() || pageIndices.length === 0) return;
    await docClient.docInvoke(docId, 'pdf.prefetch_pages', {
      page_indices: pageIndices,
      scale,
      rotation_deg: rotationDeg,
    });
  },

  async pdfGetPageText(docId: number, pageIndex: number): Promise<PdfTextSpan[]> {
    return docClient.docInvoke<PdfTextSpan[]>(docId, 'pdf.get_page_text', {
      page_index: pageIndex,
    });
  },

  async pdfGetPageContentBox(docId: number, pageIndex: number): Promise<PdfContentBox> {
    if (!isTauriRuntime()) {
      return { x: 0, y: 0, w: 1, h: 1 };
    }
    return docClient.docInvoke<PdfContentBox>(docId, 'pdf.get_page_content_box', {
      page_index: pageIndex,
    });
  },

  async pdfGetPageLinks(docId: number, pageIndex: number): Promise<PdfPageLink[]> {
    if (!isTauriRuntime()) return [];
    return docClient.docInvoke<PdfPageLink[]>(docId, 'pdf.get_page_links', {
      page_index: pageIndex,
    });
  },

  async pdfGetPageAnnotations(docId: number, pageIndex: number): Promise<PdfPageAnnotation[]> {
    if (!isTauriRuntime()) return [];
    return docClient.docInvoke<PdfPageAnnotation[]>(docId, 'pdf.get_page_annotations', {
      page_index: pageIndex,
    });
  },

  async pdfListAllAnnotations(
    docId: number,
    requestId: number,
  ): Promise<PdfDocumentAnnotationItem[]> {
    if (!isTauriRuntime()) return [];
    return docClient.docInvoke<PdfDocumentAnnotationItem[]>(
      docId,
      'pdf.list_all_annotations',
      null,
      requestId,
    );
  },

  async pdfSaveAttachment(docId: number, index: number): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('pdf_save_attachment', { docId, index });
  },

  async pdfOpenAttachment(docId: number, index: number): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string>('pdf_open_attachment', { docId, index });
  },

  async pdfPrintDocument(docId: number, currentPage: number): Promise<PdfPrintResult> {
    if (!isTauriRuntime()) {
      return { printed: false, pages_printed: 0, restricted: false };
    }
    return invoke<PdfPrintResult>('pdf_print_document', { docId, currentPage });
  },

  async pdfSearch(
    docId: number,
    query: string,
    caseSensitive: boolean,
    requestId: number,
  ): Promise<void> {
    await docClient.docInvoke(
      docId,
      'pdf.search',
      { query, case_sensitive: caseSensitive },
      requestId,
    );
  },

  async pdfSearchDetailed(
    docId: number,
    query: string,
    caseSensitive: boolean,
    wholeWord: boolean,
    requestId: number,
  ): Promise<PdfSearchResponse> {
    if (!isTauriRuntime()) {
      return { total_matches: 0, truncated: false, matches: [] };
    }
    return docClient.docInvoke<PdfSearchResponse>(
      docId,
      'pdf.search_detailed',
      {
        query,
        case_sensitive: caseSensitive,
        whole_word: wholeWord,
      },
      requestId,
    );
  },
};
