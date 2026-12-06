export type ImageBgMode = 'checker' | 'light' | 'dark';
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

export interface ImageExifMetadata {
  orientation: number;
  camera_make: string | null;
  camera_model: string | null;
  date_time: string | null;
  exposure_time: string | null;
  f_number: string | null;
  iso: string | null;
  focal_length: string | null;
}

export interface ImageDocumentInfo {
  width: number;
  height: number;
  format: string;
  color_space: string;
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
}
