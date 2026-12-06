import type {
  EpubBookInfo,
  EpubChapterContent,
  EpubResolvedLocation,
} from '../types/epub';
import { docClient } from './docClient';

export const epubClient = {
  async epubGetBookInfo(docId: number): Promise<EpubBookInfo> {
    return docClient.docInvoke<EpubBookInfo>(docId, 'epub.get_book_info');
  },

  async epubReadChapter(docId: number, spineIndex: number): Promise<EpubChapterContent> {
    return docClient.docInvoke<EpubChapterContent>(docId, 'epub.read_chapter', {
      spine_index: spineIndex,
    });
  },

  async epubResolveCfi(docId: number, cfi: string): Promise<EpubResolvedLocation> {
    return docClient.docInvoke<EpubResolvedLocation>(docId, 'epub.resolve_cfi', { cfi });
  },
};
