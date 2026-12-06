import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageViewer } from '../components/ImageViewer';
import { initI18nWithManifest } from '../i18n';
import { engineClient } from '../services/engineClient';
import { useAppStore } from '../store/appStore';
import type { DocOpenResponse } from '../types/engine';

const baseImageTab: DocOpenResponse = {
  doc_id: 10,
  file_id: 'img-1',
  uri: 'file:///D:/images/a.png',
  viewer_kind: 'image',
  capabilities: {
    read: true,
    search: false,
    outline: false,
    text_extract: false,
    edit: false,
    export: false,
  },
  metadata: { title: 'a.png', mime_or_ext: 'png', size_bytes: 102400 },
  fast_fingerprint: 'fp-img-1',
  canonical_key: null,
  last_anchor: null,
  open_ms: 2,
};

describe('ImageViewer component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({ tabs: [], activeDocId: null, imageViewStates: {} });
  });

  it('renders image info, EXIF drawer, zoom/rotate controls, and sibling ArrowRight navigation', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const onNavigate = vi.fn();

    vi.spyOn(engineClient, 'imageGetInfo').mockResolvedValue({
      width: 1600,
      height: 1200,
      format: 'JPEG',
      color_space: 'Rgb8',
      file_size: 102400,
      is_animated: false,
      is_svg: false,
      is_tiled: false,
      tile_size: 512,
      tile_cols: 0,
      tile_rows: 0,
      preview_width: 1600,
      preview_height: 1200,
      exif: {
        orientation: 6,
        camera_make: 'OmniCam',
        camera_model: 'OV-1',
        date_time: '2026:12:01 12:00:00',
        exposure_time: '1/125 s',
        f_number: 'f/2.8',
        iso: '200',
        focal_length: '35 mm',
      },
    });
    vi.spyOn(engineClient, 'imageListSiblings').mockResolvedValue([
      { uri: 'file:///D:/images/b.png', display_name: 'b.png' },
      { uri: 'file:///D:/images/a.png', display_name: 'a.png' },
    ]);
    const prefetchSpy = vi.spyOn(engineClient, 'imagePrefetch').mockResolvedValue();

    render(
      <I18nextProvider i18n={i18n}>
        <ImageViewer tab={baseImageTab} onNavigateUri={onNavigate} />
      </I18nextProvider>,
    );

    expect(await screen.findByText(/1600 × 1200 · JPEG/)).toBeInTheDocument();
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(prefetchSpy).toHaveBeenCalledWith(['file:///D:/images/b.png']);

    // Rotate 90deg right
    fireEvent.click(screen.getByText('Rotate Right'));
    const layer = screen.getByTestId('image-transform-layer');
    expect(layer.style.transform).toContain('rotate(90deg)');

    // Toggle EXIF info drawer
    fireEvent.click(screen.getByText('Info'));
    const sidebar = await screen.findByTestId('image-exif-sidebar');
    expect(sidebar).toHaveTextContent('OmniCam OV-1');
    expect(sidebar).toHaveTextContent('1/125 s');

    // Toggle background mode
    const bgBtn = screen.getByText('Checkerboard');
    fireEvent.click(bgBtn);
    expect(screen.getByText('Light Bg')).toBeInTheDocument();

    // Navigate next with ArrowRight
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(onNavigate).toHaveBeenCalledWith('file:///D:/images/b.png');
    });
  });

  it('requests visible 512x512 tiles when zoomed into a large tiled image', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'imageGetInfo').mockResolvedValue({
      width: 8000,
      height: 8000,
      format: 'PNG',
      color_space: 'Rgb8',
      file_size: 5543434,
      is_animated: false,
      is_svg: false,
      is_tiled: true,
      tile_size: 512,
      tile_cols: 16,
      tile_rows: 16,
      preview_width: 1600,
      preview_height: 1600,
      exif: {
        orientation: 1,
        camera_make: null,
        camera_model: null,
        date_time: null,
        exposure_time: null,
        f_number: null,
        iso: null,
        focal_length: null,
      },
    });
    vi.spyOn(engineClient, 'imageListSiblings').mockResolvedValue([
      { uri: 'file:///D:/images/huge.png', display_name: 'huge.png' },
    ]);

    render(
      <I18nextProvider i18n={i18n}>
        <ImageViewer
          tab={{ ...baseImageTab, doc_id: 11, uri: 'file:///D:/images/huge.png' }}
          onNavigateUri={vi.fn()}
        />
      </I18nextProvider>,
    );

    expect(await screen.findByText('Tiled')).toBeInTheDocument();
    fireEvent.click(screen.getByText('1:1'));

    const tile = await screen.findByTestId('image-tile-7-7');
    expect(tile.getAttribute('src')).toContain('/image/11/tile/0/7/7');
  });
});
