import { create } from 'zustand';
import type {
  AdSlotConfig,
  AnchorCoordinate,
  AppErrorPayload,
  DocOpenResponse,
  EntitlementStatus,
  RecentFileSummary,
} from '../types/engine';

export type ThemeId = 'light' | 'paper' | 'sepia' | 'dark';
export type DefaultViewportFitMode = 'auto' | 'fit_width' | 'fit_page' | 'actual_size';
export type TextViewMode =
  | 'source'
  | 'markdown'
  | 'csv_table'
  | 'json_tree'
  | 'ignore_rules'
  | 'config_view'
  | 'xml_tree'
  | 'prose_reader';
export type MarkdownWidthMode = 'standard' | 'wide' | 'full';
export type ImageBgMode = 'checker' | 'light' | 'dark';
export type EpubLayoutMode = 'scroll' | 'single' | 'spread';
export type EpubWritingMode = 'horizontal' | 'vertical';
export type EpubFontFamily = 'serif' | 'sans';
export type PdfLayoutMode = 'continuous' | 'continuous_spread' | 'single' | 'spread';
export type PdfSidebarMode =
  | 'none'
  | 'outline'
  | 'thumbs'
  | 'bookmarks'
  | 'annotations'
  | 'attachments'
  | 'search';
export type PdfFitMode = 'custom' | 'fit_width' | 'fit_page';
export type PdfInteractionMode = 'select' | 'hand';
export type PdfPaperToneMode = 'original' | 'theme' | 'dark_soft';

export interface TabViewState {
  startLine: number;
  colStart: number;
  wrap: boolean;
  fontSize: number;
  viewMode: TextViewMode;
  encodingOverride?: string | null;
  foldAllStacks?: boolean;
  collapsedStackHeads?: number[];
  expandedStackHeads?: number[];
  highlightRules?: Array<{
    id: string;
    pattern: string;
    slot: 0 | 1 | 2 | 3 | 4;
    enabled: boolean;
    caseSensitive: boolean;
  }>;
  searchOpen?: boolean;
  searchMode?: 'find' | 'filter';
  searchQuery?: string;
  excludeQuery?: string;
  includeChips?: Array<{ id: string; term: string; enabled: boolean }>;
  excludeChips?: Array<{ id: string; term: string; enabled: boolean }>;
  includeMode?: 'all' | 'any';
  selectedLevels?: string[];
  includeStackTraces?: boolean;
  caseSensitive?: boolean;
  useRegex?: boolean;
  selectedTimeRange?: { startMs: number; endMs: number } | null;
  histogramZoomStack?: Array<{ startMs: number; endMs: number }>;
  histogramOpen?: boolean;
  bookmarksOpen?: boolean;
  resultsDrawerOpen?: boolean;
  filterStartIndex?: number;
  focusedLineNumber?: number | null;
  tailEnabled?: boolean;
  forceLogMode?: boolean;
  mdTocOpen?: boolean;
  mdWidthMode?: MarkdownWidthMode;
}

export type ImageFitKind = 'window' | 'width' | 'custom';

export interface ImageTabViewState {
  scale: number;
  tx: number;
  ty: number;
  rotation: number;
  bgMode: ImageBgMode;
  showInfo: boolean;
  fitMode: boolean;
  fitKind?: ImageFitKind;
}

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

export interface PdfTabViewState {
  currentPage: number;
  scrollNormY?: number;
  zoom: number;
  layout: PdfLayoutMode;
  sidebar: PdfSidebarMode;
  rotation?: number;
  fitMode?: PdfFitMode;
  interactionMode?: PdfInteractionMode;
  paperTone?: PdfPaperToneMode;
  coverPage?: boolean;
  trimMargins?: boolean;
  searchOpen?: boolean;
  searchQuery?: string;
}

export interface OfficeTabViewState {
  sheetIndex: number;
  selectedRow: number;
  selectedCol: number;
  freezeHeader: boolean;
  slideIndex: number;
  outlineOpen: boolean;
  paragraphIndex: number;
  docxWidthMode?: MarkdownWidthMode;
}

export interface AppState {
  tabs: DocOpenResponse[];
  activeDocId: number | null;
  tabViewStates: Record<number, TabViewState>;
  imageViewStates: Record<number, ImageTabViewState>;
  epubViewStates: Record<number, EpubTabViewState>;
  pdfViewStates: Record<number, PdfTabViewState>;
  officeViewStates: Record<number, OfficeTabViewState>;
  recentFiles: RecentFileSummary[];
  theme: ThemeId;
  locale: string;
  defaultFitMode: DefaultViewportFitMode;
  entitlement: EntitlementStatus;
  adConfig: AdSlotConfig;
  adDelayElapsed: boolean;
  lastError: AppErrorPayload | null;
  zenMode: boolean;
  snapshotTriggerSeq: number;
  setLocale: (locale: string) => void;
  setTheme: (theme: ThemeId) => void;
  setDefaultFitMode: (mode: DefaultViewportFitMode) => void;
  setZenMode: (enabled: boolean) => void;
  requestSnapshot: () => void;
  setRecentFiles: (items: RecentFileSummary[]) => void;
  setEntitlement: (status: EntitlementStatus) => void;
  setAdConfig: (cfg: AdSlotConfig) => void;
  setAdDelayElapsed: (ready: boolean) => void;
  setLastError: (err: AppErrorPayload | null) => void;
  openTab: (doc: DocOpenResponse) => void;
  replaceTab: (oldDocId: number, newDoc: DocOpenResponse) => void;
  selectTab: (docId: number | null) => void;
  closeTab: (docId: number) => void;
  setTabViewState: (docId: number, viewState: TabViewState) => void;
  setImageViewState: (docId: number, viewState: ImageTabViewState) => void;
  setEpubViewState: (docId: number, viewState: EpubTabViewState) => void;
  setPdfViewState: (docId: number, viewState: PdfTabViewState) => void;
  setOfficeViewState: (docId: number, viewState: OfficeTabViewState) => void;
  updateTabAnchor: (docId: number, anchor: AnchorCoordinate) => void;
  updateTabViewState: (
    docId: number,
    viewState: Record<string, unknown>,
    zoomScale?: number,
  ) => void;
  updateCanonicalHash: (fileId: string, canonicalKey: string) => void;
}

export const useAppStore = create<AppState>((set) => ({
  tabs: [],
  activeDocId: null,
  tabViewStates: {},
  imageViewStates: {},
  epubViewStates: {},
  pdfViewStates: {},
  officeViewStates: {},
  recentFiles: [],
  theme: 'light',
  locale: 'en',
  defaultFitMode: 'auto',
  entitlement: { tier: 'free', offline_grace_active: false },
  adConfig: { enabled: true, delay_ms: 1500, consent_required: false, payload_ready: true },
  adDelayElapsed: false,
  lastError: null,
  zenMode: false,
  snapshotTriggerSeq: 0,

  setLocale: (locale) => set({ locale }),
  setTheme: (theme) => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
    }
    set({ theme });
  },
  setDefaultFitMode: (defaultFitMode) => set({ defaultFitMode }),
  setZenMode: (zenMode) => set({ zenMode }),
  requestSnapshot: () => set((s) => ({ snapshotTriggerSeq: s.snapshotTriggerSeq + 1 })),
  setRecentFiles: (recentFiles) => set({ recentFiles }),
  setEntitlement: (entitlement) => set({ entitlement }),
  setAdConfig: (adConfig) => set({ adConfig }),
  setAdDelayElapsed: (adDelayElapsed) => set({ adDelayElapsed }),
  setLastError: (lastError) => set({ lastError }),

  openTab: (doc) =>
    set((state) => {
      const existing = state.tabs.find((t) => t.uri === doc.uri);
      if (existing) {
        return { activeDocId: existing.doc_id, lastError: null };
      }
      return {
        tabs: [...state.tabs, doc],
        activeDocId: doc.doc_id,
        lastError: null,
      };
    }),

  selectTab: (activeDocId) => set({ activeDocId, lastError: null }),

  replaceTab: (oldDocId, newDoc) =>
    set((state) => {
      const idx = state.tabs.findIndex((t) => t.doc_id === oldDocId);
      const nextTabs =
        idx >= 0 ? state.tabs.map((t, i) => (i === idx ? newDoc : t)) : [...state.tabs, newDoc];
      const { [oldDocId]: _oldText, ...restText } = state.tabViewStates;
      const { [oldDocId]: _oldImg, ...restImg } = state.imageViewStates;
      const { [oldDocId]: _oldEpub, ...restEpub } = state.epubViewStates;
      const { [oldDocId]: _oldPdf, ...restPdf } = state.pdfViewStates;
      const { [oldDocId]: _oldOffice, ...restOffice } = state.officeViewStates;
      return {
        tabs: nextTabs,
        activeDocId: newDoc.doc_id,
        tabViewStates: restText,
        imageViewStates: restImg,
        epubViewStates: restEpub,
        pdfViewStates: restPdf,
        officeViewStates: restOffice,
        lastError: null,
      };
    }),

  closeTab: (docId) =>
    set((state) => {
      const next = state.tabs.filter((t) => t.doc_id !== docId);
      const nextActive =
        state.activeDocId === docId ? (next.length > 0 ? next[next.length - 1].doc_id : null) : state.activeDocId;
      const { [docId]: _removed, ...restViewStates } = state.tabViewStates;
      const { [docId]: _removedImg, ...restImg } = state.imageViewStates;
      const { [docId]: _removedEpub, ...restEpub } = state.epubViewStates;
      const { [docId]: _removedPdf, ...restPdf } = state.pdfViewStates;
      const { [docId]: _removedOffice, ...restOffice } = state.officeViewStates;
      return {
        tabs: next,
        activeDocId: nextActive,
        tabViewStates: restViewStates,
        imageViewStates: restImg,
        epubViewStates: restEpub,
        pdfViewStates: restPdf,
        officeViewStates: restOffice,
      };
    }),

  setTabViewState: (docId, viewState) =>
    set((state) => ({
      tabViewStates: { ...state.tabViewStates, [docId]: viewState },
    })),

  setImageViewState: (docId, viewState) =>
    set((state) => ({
      imageViewStates: { ...state.imageViewStates, [docId]: viewState },
    })),

  setEpubViewState: (docId, viewState) =>
    set((state) => ({
      epubViewStates: { ...state.epubViewStates, [docId]: viewState },
    })),

  setPdfViewState: (docId, viewState) =>
    set((state) => ({
      pdfViewStates: { ...state.pdfViewStates, [docId]: viewState },
    })),

  setOfficeViewState: (docId, viewState) =>
    set((state) => ({
      officeViewStates: { ...state.officeViewStates, [docId]: viewState },
    })),

  updateTabAnchor: (docId, anchor) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.doc_id === docId ? { ...tab, last_anchor: anchor } : tab)),
    })),

  updateTabViewState: (docId, viewState, zoomScale) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.doc_id === docId
          ? {
              ...tab,
              view_state: viewState,
              ...(zoomScale !== undefined ? { zoom_scale: zoomScale } : {}),
            }
          : tab,
      ),
    })),

  updateCanonicalHash: (fileId, canonicalKey) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.file_id === fileId ? { ...tab, canonical_key: canonicalKey } : tab)),
    })),
}));
