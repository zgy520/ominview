export type EpubLayoutMode = 'scroll' | 'single' | 'spread';
export type EpubWritingMode = 'horizontal' | 'vertical';
export type EpubFontFamily = 'serif' | 'sans';

export interface EpubTabViewState {
  spineIndex: number;
  blockIndex: number;
  layout: EpubLayoutMode;
  writingMode: EpubWritingMode;
  fontSize: number;
  lineHeight: number;
  marginLevel: number;
  fontFamily: EpubFontFamily;
  tocOpen: boolean;
  pageIndex: number;
}

export interface EpubSpineItem {
  index: number;
  id: string;
  href: string;
  media_type: string;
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
  page_progression: string;
  spine_count: number;
  spine: EpubSpineItem[];
  toc: EpubTocItem[];
}

export interface EpubChapterContent {
  spine_index: number;
  title: string;
  href: string;
  html: string;
  prev_index: number | null;
  next_index: number | null;
}

export interface EpubResolvedLocation {
  spine_index: number;
  block_index: number;
}
