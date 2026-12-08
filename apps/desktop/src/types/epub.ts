export type EpubLayoutMode = 'scroll' | 'single' | 'spread';
export type EpubWritingMode = 'horizontal' | 'vertical';
export type EpubFontFamily = 'publisher' | 'serif' | 'sans' | 'mono';
export type EpubStyleMode = 'publisher' | 'clean';
export type EpubSidebarTab = 'toc' | 'bookmarks' | 'search';

export interface EpubTabViewState {
  spineIndex: number;
  blockIndex: number;
  layout: EpubLayoutMode;
  writingMode: EpubWritingMode;
  fontSize: number;
  lineHeight: number;
  marginLevel: number;
  fontFamily: EpubFontFamily;
  styleMode?: EpubStyleMode;
  tocOpen: boolean;
  pageIndex: number;
}

export interface EpubSpineItem {
  index: number;
  id: string;
  href: string;
  media_type: string;
  linear?: boolean;
  properties?: string;
  byte_len?: number;
}

export interface EpubTocItem {
  title: string;
  level: number;
  spine_index: number;
  fragment: string | null;
  href: string;
}

export interface EpubBookInfo {
  title: string;
  author: string;
  language: string;
  publisher?: string;
  description?: string;
  unique_identifier?: string;
  cover_href?: string | null;
  page_progression: string;
  rendition_layout?: string;
  total_spine_bytes?: number;
  spine_count: number;
  spine: EpubSpineItem[];
  toc: EpubTocItem[];
  landmarks?: EpubTocItem[];
}

export interface EpubChapterContent {
  spine_index: number;
  title: string;
  href: string;
  html: string;
  css?: string;
  is_fixed_layout?: boolean;
  prev_index: number | null;
  next_index: number | null;
}

export interface EpubResolvedLocation {
  spine_index: number;
  block_index: number;
  char_offset?: number | null;
}

export interface EpubSearchHit {
  spine_index: number;
  chapter_title: string;
  block_index: number;
  occurrence_in_block: number;
  char_offset: number;
  snippet: string;
  match_text: string;
  cfi: string;
}

export interface EpubSearchResponse {
  hits: EpubSearchHit[];
  truncated: boolean;
  scanned_chapters: number;
  cancelled: boolean;
}
