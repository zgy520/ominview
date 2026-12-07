import { create } from 'zustand';
import type {
  AdSlotConfig,
  AnchorCoordinate,
  AppErrorPayload,
  DocOpenResponse,
  EntitlementStatus,
  RecentFileSummary,
} from '../types/core';
import type { ImageCheckerMode, ImageStageBackdrop } from '../types/image';

export type ThemeId = 'light' | 'paper' | 'sepia' | 'dark';
export type DefaultViewportFitMode = 'auto' | 'fit_width' | 'fit_page' | 'actual_size';
export type TocSide = 'left' | 'right';

export interface AppState {
  tabs: DocOpenResponse[];
  activeDocId: number | null;
  viewerStates: Record<number, Record<string, unknown>>;
  recentFiles: RecentFileSummary[];
  theme: ThemeId;
  locale: string;
  defaultFitMode: DefaultViewportFitMode;
  tocSide: TocSide;
  setTocSide: (side: TocSide) => void;
  entitlement: EntitlementStatus;
  adConfig: AdSlotConfig;
  adDelayElapsed: boolean;
  lastError: AppErrorPayload | null;
  zenMode: boolean;
  snapshotTriggerSeq: number;
  imageFilmstripOpen: boolean;
  imageInfoOpen: boolean;
  imageStageBg: ImageStageBackdrop;
  imageCheckerMode: ImageCheckerMode;
  setImageFilmstripOpen: (open: boolean) => void;
  setImageInfoOpen: (open: boolean) => void;
  setImageStageBg: (bg: ImageStageBackdrop) => void;
  setImageCheckerMode: (mode: ImageCheckerMode) => void;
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
  setViewerState: (docId: number, viewState: Record<string, unknown>) => void;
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
  viewerStates: {},
  recentFiles: [],
  theme: 'light',
  locale: 'en',
  defaultFitMode: 'auto',
  tocSide: 'left',
  setTocSide: (tocSide) => set({ tocSide }),
  entitlement: { tier: 'free', offline_grace_active: false },
  adConfig: { enabled: true, delay_ms: 1500, consent_required: false, payload_ready: true },
  adDelayElapsed: false,
  lastError: null,
  zenMode: false,
  snapshotTriggerSeq: 0,
  imageFilmstripOpen: false,
  imageInfoOpen: false,
  imageStageBg: 'auto',
  imageCheckerMode: 'auto',

  setImageFilmstripOpen: (imageFilmstripOpen) => set({ imageFilmstripOpen }),
  setImageInfoOpen: (imageInfoOpen) => set({ imageInfoOpen }),
  setImageStageBg: (imageStageBg) => set({ imageStageBg }),
  setImageCheckerMode: (imageCheckerMode) => set({ imageCheckerMode }),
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
      const { [oldDocId]: _removed, ...restViewerStates } = state.viewerStates;
      const nextActive =
        state.activeDocId === oldDocId || state.activeDocId === null
          ? newDoc.doc_id
          : state.activeDocId;
      return {
        tabs: nextTabs,
        activeDocId: nextActive,
        viewerStates: restViewerStates,
        lastError: null,
      };
    }),

  closeTab: (docId) =>
    set((state) => {
      const next = state.tabs.filter((t) => t.doc_id !== docId);
      const nextActive =
        state.activeDocId === docId
          ? next.length > 0
            ? next[next.length - 1].doc_id
            : null
          : state.activeDocId;
      const { [docId]: _removed, ...restViewerStates } = state.viewerStates;
      return {
        tabs: next,
        activeDocId: nextActive,
        viewerStates: restViewerStates,
      };
    }),

  setViewerState: (docId, viewState) =>
    set((state) => ({
      viewerStates: { ...state.viewerStates, [docId]: viewState },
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

export function getViewerState<T>(docId: number): T | undefined {
  return useAppStore.getState().viewerStates[docId] as T | undefined;
}
