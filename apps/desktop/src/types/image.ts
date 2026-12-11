export type ImageBgMode = 'checker' | 'light' | 'dark';
export type ImageStageBackdrop = 'auto' | 'neutral' | 'light' | 'dark' | 'black';
export type ImageCheckerMode = 'auto' | 'on' | 'off';
export type ImageFitKind = 'window' | 'width' | 'custom';
export type ImageSiblingSortMode = 'name' | 'mtime_desc' | 'size_desc';

export interface ImageTabViewState {
  scale: number;
  tx: number;
  ty: number;
  rotation: number;
  flipH?: boolean;
  flipV?: boolean;
  stageBg?: ImageStageBackdrop;
  checkerMode?: ImageCheckerMode;
  /** Legacy persisted field kept for seamless upgrade from earlier saved tab states. */
  bgMode?: ImageBgMode;
  pixelated?: boolean;
  showFilmstrip?: boolean;
  showInfo: boolean;
  fitMode: boolean;
  fitKind?: ImageFitKind;
}

export type {
  ImageDocumentInfo,
  ImageExifMetadata,
  ImageSiblingItem,
} from '../generated/image';
