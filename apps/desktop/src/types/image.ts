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

export interface ImageExifMetadata {
  orientation: number;
  camera_make: string | null;
  camera_model: string | null;
  lens_model?: string | null;
  date_time: string | null;
  exposure_time: string | null;
  f_number: string | null;
  iso: string | null;
  focal_length: string | null;
  gps_coords?: string | null;
}

export interface ImageDocumentInfo {
  width: number;
  height: number;
  format: string;
  color_space: string;
  color_profile?: string | null;
  bit_depth?: number | null;
  has_alpha?: boolean;
  file_size: number;
  is_animated: boolean;
  is_svg: boolean;
  is_tiled: boolean;
  tile_size: number;
  tile_cols: number;
  tile_rows: number;
  preview_width: number;
  preview_height: number;
  exif: ImageExifMetadata;
}

export interface ImageSiblingItem {
  uri: string;
  display_name: string;
  size_bytes?: number | null;
  modified_at?: number | null;
}
