import type {
  OfficeDocumentInfo,
  PptxSlideContent,
  SheetRangeResponse,
} from '../types/office';
import { docClient } from './docClient';

export const officeClient = {
  async officeGetInfo(docId: number): Promise<OfficeDocumentInfo> {
    return docClient.docInvoke<OfficeDocumentInfo>(docId, 'office.get_info');
  },

  async officeSheetRange(
    docId: number,
    sheetIndex: number,
    rowStart: number,
    rowCount: number,
    colStart: number,
    colCount: number,
  ): Promise<SheetRangeResponse> {
    return docClient.docInvoke<SheetRangeResponse>(docId, 'office.sheet_range', {
      sheet_index: sheetIndex,
      row_start: rowStart,
      row_count: rowCount,
      col_start: colStart,
      col_count: colCount,
    });
  },

  async officeGetSlide(docId: number, slideIndex: number): Promise<PptxSlideContent> {
    return docClient.docInvoke<PptxSlideContent>(docId, 'office.get_slide', {
      slide_index: slideIndex,
    });
  },
};
