import type {
  EpubBookInfo,
  EpubChapterContent,
  EpubResolvedLocation,
  EpubSearchResponse,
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

  async epubSearch(
    docId: number,
    query: string,
    caseSensitive = false,
    maxHits = 200,
    requestId = 0,
    wholeWord = false,
    spineIndex: number | null = null,
    useRegex = false,
  ): Promise<EpubSearchResponse> {
    return docClient.docInvoke<EpubSearchResponse>(
      docId,
      'epub.search',
      {
        query,
        case_sensitive: caseSensitive,
        whole_word: wholeWord,
        use_regex: useRegex,
        max_hits: maxHits,
        spine_index: spineIndex,
      },
      requestId,
    );
  },
};
