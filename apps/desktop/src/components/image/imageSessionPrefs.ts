import { create } from 'zustand';
import type { ImageCheckerMode, ImageStageBackdrop } from '../../types/image';

/**
 * Image viewer choices shared by every open image tab for the current session: stage
 * backdrop, transparency grid, filmstrip and info inspector visibility.
 *
 * They live in the image slice rather than in the global app store, which must stay
 * format-agnostic (enforced by `tests/scripts/check_architecture.py`).
 */
export interface ImageSessionPrefsState {
  stageBg: ImageStageBackdrop;
  checkerMode: ImageCheckerMode;
  filmstripOpen: boolean;
  infoOpen: boolean;
  setStageBg: (bg: ImageStageBackdrop) => void;
  setCheckerMode: (mode: ImageCheckerMode) => void;
  setFilmstripOpen: (open: boolean) => void;
  setInfoOpen: (open: boolean) => void;
}

export const useImageSessionPrefs = create<ImageSessionPrefsState>((set) => ({
  stageBg: 'auto',
  checkerMode: 'auto',
  filmstripOpen: false,
  infoOpen: false,
  setStageBg: (stageBg) => set({ stageBg }),
  setCheckerMode: (checkerMode) => set({ checkerMode }),
  setFilmstripOpen: (filmstripOpen) => set({ filmstripOpen }),
  setInfoOpen: (infoOpen) => set({ infoOpen }),
}));
