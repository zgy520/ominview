import type {
  OfficeDocumentInfo,
  PptxSlideContent,
  SheetRangeResponse,
} from '../types/office';
import { invokeDocumentAction } from './contractClient';

export const officeClient = {
  async officeGetInfo(docId: number): Promise<OfficeDocumentInfo> {
    return invokeDocumentAction(docId, 'office.get_info', null);
  },

  async officeSheetRange(
    docId: number,
    sheetIndex: number,
    rowStart: number,
    rowCount: number,
    colStart: number,
    colCount: number,
  ): Promise<SheetRangeResponse> {
    return invokeDocumentAction(docId, 'office.sheet_range', {
      sheet_index: sheetIndex,
      row_start: rowStart,
      row_count: rowCount,
      col_start: colStart,
      col_count: colCount,
    });
  },

  async officeGetSlide(docId: number, slideIndex: number): Promise<PptxSlideContent> {
    return invokeDocumentAction(docId, 'office.get_slide', {
      slide_index: slideIndex,
    });
  },
};
