import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageViewer } from '../components/ImageViewer';
import { useImageSessionPrefs } from '../components/image/imageSessionPrefs';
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
    useAppStore.setState({
      tabs: [],
      activeDocId: null,
      viewerStates: {},
    });
    useImageSessionPrefs.setState({
      filmstripOpen: false,
      infoOpen: false,
      stageBg: 'auto',
      checkerMode: 'auto',
    });
  });

  it('provides compact classic viewer controls, unified view menu, stage hover arrows, EXIF & ArrowRight nav', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const onNavigate = vi.fn();

    vi.spyOn(engineClient, 'imageGetInfo').mockResolvedValue({
      width: 1600,
      height: 1200,
      format: 'JPEG',
      color_space: 'Rgb8',
      has_alpha: false,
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
    expect(screen.getByTestId('image-stage-prev')).toBeInTheDocument();
    expect(screen.getByTestId('image-stage-next')).toBeInTheDocument();

    // Stage uses clean neutral backdrop; opaque JPEG image frame has no checkerboard
    const stage = screen.getByTestId('image-stage');
    expect(stage.className).not.toContain('ov-checkerboard');
    expect(stage.className).toContain('cursor-default');
    expect(stage.style.backgroundColor).toBe('var(--ov-img-stage-bg)');
    const layer = screen.getByTestId('image-transform-layer');
    expect(layer.className).not.toContain('ov-checkerboard');
    expect(layer.className).toContain('ov-image-frame');

    // Fitted image cannot be dragged out of center
    const initialTransform = layer.style.transform;
    fireEvent(
      stage,
      new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 200, clientY: 200 }),
    );
    fireEvent(
      stage,
      new MouseEvent('pointermove', { bubbles: true, button: 0, clientX: 320, clientY: 290 }),
    );
    fireEvent(stage, new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    expect(layer.style.transform).toBe(initialTransform);

    // Rotate 90deg right via icon button
    fireEvent.click(screen.getByLabelText('Rotate Right'));
    expect(layer.style.transform).toContain('rotate(90deg)');

    // Toggle EXIF info drawer & histogram via icon button
    fireEvent.click(screen.getByLabelText('Info'));
    const sidebar = await screen.findByTestId('image-exif-sidebar');
    expect(sidebar).toHaveTextContent('OmniCam OV-1');
    expect(sidebar).toHaveTextContent('1/125 s');
    expect(screen.getByTestId('image-histogram-canvas')).toBeInTheDocument();

    // Open unified View menu: toggle Flip H, Checkerboard, and Neutral Gray backdrop
    fireEvent.click(screen.getByTestId('image-view-menu-btn'));
    expect(screen.getByTestId('image-view-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('image-flip-h-btn'));
    expect(layer.style.transform).toContain('scale(-1, 1)');

    fireEvent.click(screen.getByTestId('image-checker-on'));
    expect(screen.getByTestId('image-transform-layer').className).toContain('ov-checkerboard');
    expect(screen.getByTestId('image-stage').className).not.toContain('ov-checkerboard');

    fireEvent.click(screen.getByTestId('image-backdrop-neutral'));
    expect(screen.getByTestId('image-stage').style.backgroundColor).toBe('rgb(82, 85, 92)');

    // Toggle Filmstrip and verify sibling thumbnail buttons
    fireEvent.click(screen.getByTestId('image-filmstrip-toggle'));
    const filmstrip = await screen.findByTestId('image-filmstrip');
    expect(filmstrip).toBeInTheDocument();
    expect(screen.getByTestId('image-filmstrip-active')).toHaveAttribute('title', 'a.png');

    // Zoom to 1:1 via Zoom Preset menu -> minimap appears and panning becomes enabled
    fireEvent.click(screen.getByTestId('image-zoom-preset-btn'));
    fireEvent.click(screen.getByTestId('image-actual-size-menu-btn'));
    expect(screen.getByTestId('image-minimap')).toBeInTheDocument();
    expect(stage.className).toContain('cursor-grab');
    const zoomedTransform = layer.style.transform;
    fireEvent(
      stage,
      new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 300, clientY: 300 }),
    );
    fireEvent(
      stage,
      new MouseEvent('pointermove', { bubbles: true, button: 0, clientX: 240, clientY: 250 }),
    );
    fireEvent(stage, new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    expect(layer.style.transform).not.toBe(zoomedTransform);

    // Navigate next with ArrowRight
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(onNavigate).toHaveBeenCalledWith('file:///D:/images/b.png');
    });
  });

  it('keeps filmstrip, backdrop, and info drawer open across sibling tab replacement, and toggles single quick-fit button', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    const onNavigate = vi.fn();

    vi.spyOn(engineClient, 'imageGetInfo').mockResolvedValue({
      width: 1200,
      height: 2400,
      format: 'PNG',
      color_space: 'Rgb8',
      has_alpha: false,
      file_size: 40960,
      is_animated: false,
      is_svg: false,
      is_tiled: false,
      tile_size: 512,
      tile_cols: 0,
      tile_rows: 0,
      preview_width: 1200,
      preview_height: 2400,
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
      { uri: 'file:///D:/images/a.png', display_name: 'a.png' },
      { uri: 'file:///D:/images/b.png', display_name: 'b.png' },
    ]);
    vi.spyOn(engineClient, 'imagePrefetch').mockResolvedValue();

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <ImageViewer tab={baseImageTab} onNavigateUri={onNavigate} />
      </I18nextProvider>,
    );

    await screen.findByText(/1200 × 2400 · PNG/);

    // Single quick-fit button toggles Fit Width <-> Fit Window
    const quickFit = screen.getByTestId('image-fit-width-btn');
    fireEvent.click(quickFit);
    expect(quickFit.className).toContain('ov-btn-ghost-active');
    fireEvent.click(quickFit);
    expect(quickFit.className).not.toContain('ov-btn-ghost-active');

    // Open Filmstrip, Info sidebar, and pick Dark backdrop
    fireEvent.click(screen.getByTestId('image-filmstrip-toggle'));
    fireEvent.click(screen.getByLabelText('Info'));
    fireEvent.click(screen.getByTestId('image-view-menu-btn'));
    fireEvent.click(screen.getByTestId('image-backdrop-dark'));

    const thumbB = screen.getByTitle('b.png');
    fireEvent.click(thumbB);
    expect(onNavigate).toHaveBeenCalledWith('file:///D:/images/b.png', []);

    // Simulate App.tsx replaceTab mounting new doc_id for b.png
    rerender(
      <I18nextProvider i18n={i18n}>
        <ImageViewer
          key={20}
          tab={{
            ...baseImageTab,
            doc_id: 20,
            uri: 'file:///D:/images/b.png',
            metadata: { title: 'b.png', mime_or_ext: 'png', size_bytes: 40960 },
            view_state: null,
          }}
          onNavigateUri={onNavigate}
        />
      </I18nextProvider>,
    );

    await screen.findByText('2 / 2');
    expect(screen.getByTestId('image-filmstrip')).toBeInTheDocument();
    expect(screen.getByTestId('image-filmstrip-active')).toHaveAttribute('title', 'b.png');
    expect(screen.getByTestId('image-exif-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('image-stage').style.backgroundColor).toBe('rgb(28, 30, 35)');
  });

  it('auto-enables clipped checkerboard on image bounds only when image has alpha channel', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'imageGetInfo').mockResolvedValue({
      width: 512,
      height: 512,
      format: 'PNG',
      color_space: 'Rgba8',
      has_alpha: true,
      file_size: 24576,
      is_animated: false,
      is_svg: false,
      is_tiled: false,
      tile_size: 512,
      tile_cols: 0,
      tile_rows: 0,
      preview_width: 512,
      preview_height: 512,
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
    vi.spyOn(engineClient, 'imageListSiblings').mockResolvedValue([]);

    render(
      <I18nextProvider i18n={i18n}>
        <ImageViewer tab={baseImageTab} onNavigateUri={vi.fn()} />
      </I18nextProvider>,
    );

    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.getByTestId('image-stage').className).not.toContain('ov-checkerboard');
    expect(screen.getByTestId('image-transform-layer').className).toContain('ov-checkerboard');
    expect(screen.queryByTestId('image-stage-prev')).not.toBeInTheDocument();
  });

  it('requests visible 512x512 tiles when zoomed into a large tiled image', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'imageGetInfo').mockResolvedValue({
      width: 8000,
      height: 8000,
      format: 'PNG',
      color_space: 'Rgb8',
      has_alpha: false,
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
    fireEvent.click(screen.getByTestId('image-zoom-preset-btn'));
    fireEvent.click(screen.getByTestId('image-actual-size-menu-btn'));

    const tile = await screen.findByTestId('image-tile-7-7');
    expect(tile.getAttribute('src')).toContain('/image/11/tile/0/7/7');
  });
});
