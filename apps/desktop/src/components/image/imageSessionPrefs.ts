import { create } from 'zustand';
import type {
  ImageCheckerMode,
  ImageSiblingSortMode,
  ImageStageBackdrop,
} from '../../types/image';

/**
 * Image viewer choices shared by every open image tab for the current session: stage
 * backdrop, transparency grid, filmstrip, sort order and info inspector visibility.
 *
 * They live in the image slice rather than in the global app store, which must stay
 * format-agnostic (enforced by `tests/scripts/check_architecture.py`).
 */
export interface ImageSessionPrefsState {
  stageBg: ImageStageBackdrop;
  checkerMode: ImageCheckerMode;
  filmstripOpen: boolean;
  infoOpen: boolean;
  sortMode: ImageSiblingSortMode;
  setStageBg: (bg: ImageStageBackdrop) => void;
  setCheckerMode: (mode: ImageCheckerMode) => void;
  setFilmstripOpen: (open: boolean) => void;
  setInfoOpen: (open: boolean) => void;
  setSortMode: (mode: ImageSiblingSortMode) => void;
}

export const useImageSessionPrefs = create<ImageSessionPrefsState>((set) => ({
  stageBg: 'auto',
  checkerMode: 'auto',
  filmstripOpen: false,
  infoOpen: false,
  sortMode: 'name',
  setStageBg: (stageBg) => set({ stageBg }),
  setCheckerMode: (checkerMode) => set({ checkerMode }),
  setFilmstripOpen: (filmstripOpen) => set({ filmstripOpen }),
  setInfoOpen: (infoOpen) => set({ infoOpen }),
  setSortMode: (sortMode) => set({ sortMode }),
}));
