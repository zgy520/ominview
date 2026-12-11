export type EpubLayoutMode = 'scroll' | 'single' | 'spread';
export type EpubWritingMode = 'horizontal' | 'vertical';
/** Whether the saved writing mode came from detection or from the reader's own choice. */
export type EpubWritingModeSource = 'auto' | 'user';
export type EpubTextDirection = 'ltr' | 'rtl';
export type EpubVerticalStepMode = 'page' | 'line';
export type EpubFontFamily = 'publisher' | 'serif' | 'sans' | 'system_sans' | 'mono';
export type EpubParagraphSpacing = 'compact' | 'normal' | 'relaxed';
export type EpubFontWeight = 'normal' | 'medium';
export type EpubStyleMode = 'publisher' | 'clean';
export type EpubTextAlign = 'auto' | 'justify' | 'start';
export type EpubMeasureWidth = 'narrow' | 'normal' | 'wide';
export type EpubSidebarTab = 'toc' | 'bookmarks' | 'search';
/** Whether footnotes the text links to are read in a pop-up (hidden in the flow) or in the text. */
export type EpubFootnoteDisplay = 'popup' | 'inline';

/**
 * Version of the persisted typography semantics. 2: the font family defaults to the book's own
 * (`publisher`) and other defaults respect publisher CSS.
 */
export const EPUB_TYPOGRAPHY_VERSION = 2;

export interface EpubTabViewState {
  spineIndex: number;
  blockIndex: number;
  layout: EpubLayoutMode;
  writingMode: EpubWritingMode;
  writingModeSource?: EpubWritingModeSource;
  verticalStepMode?: EpubVerticalStepMode;
  fontSize: number;
  lineHeight: number;
  marginLevel: number;
  fontFamily: EpubFontFamily;
  styleMode?: EpubStyleMode;
  textAlign?: EpubTextAlign;
  hyphens?: boolean;
  orphanTighten?: boolean;
  measureWidth?: EpubMeasureWidth;
  paragraphSpacing?: EpubParagraphSpacing;
  fontWeight?: EpubFontWeight;
  codeLineNumbers?: boolean;
  footnoteDisplay?: EpubFootnoteDisplay;
  typographyVersion?: number;
  splitSpineIndex?: number | null;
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
  rendition_spread?: string;
  total_spine_bytes?: number;
  spine_count: number;
  spine: EpubSpineItem[];
  toc: EpubTocItem[];
  landmarks?: EpubTocItem[];
  page_list?: EpubTocItem[];
  epub_version?: string;
  pub_date?: string;
  rights?: string;
  subjects?: string[];
  /** Writing mode the publication declares: `horizontal-tb`, `vertical-rl` or `vertical-lr`. */
  writing_mode_hint?: string | null;
  /** Inline direction the publication declares: `ltr` or `rtl`. */
  direction_hint?: string | null;
}

/** Validated presentation attributes of a chapter's `<html>` or `<body>` (see the core). */
export interface EpubRootElement {
  class?: string | null;
  lang?: string | null;
  dir?: string | null;
  style?: string | null;
}

export interface EpubChapterRoot {
  html?: EpubRootElement | null;
  body?: EpubRootElement | null;
}

export interface EpubChapterContent {
  spine_index: number;
  title: string;
  href: string;
  html: string;
  css?: string;
  is_fixed_layout?: boolean;
  linear?: boolean;
  fixed_viewport?: [number, number] | null;
  root?: EpubChapterRoot | null;
  prev_index: number | null;
  next_index: number | null;
}

/**
 * What `epub.read_chapter` returns over IPC (ADR-006): the chapter without its body and CSS,
 * which the client fetches from the `omniview-epub` protocol.
 */
export type EpubChapterMeta = Omit<EpubChapterContent, 'html' | 'css'>;

export interface EpubResolvedLocation {
  spine_index: number;
  block_index: number;
  char_offset?: number | null;
  fragment?: string | null;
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
  regex_invalid?: boolean;
}

export interface EpubChapterAnchorItem {
  id: string;
  label: string;
  kind: 'figure' | 'table';
  blockIndex: number;
}
