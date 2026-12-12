import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OfficeViewer } from '../components/OfficeViewer';
import { initI18nWithManifest } from '../i18n';
import { engineClient } from '../services/engineClient';
import { useAppStore } from '../store/appStore';
import type { DocOpenResponse } from '../types/engine';

const baseOfficeTab: DocOpenResponse = {
  doc_id: 40,
  file_id: 'off-1',
  uri: 'file:///D:/offices/workbook_sample.xlsx',
  viewer_kind: 'office',
  capabilities: {
    read: true,
    search: false,
    outline: false,
    text_extract: true,
    edit: false,
    export: false,
  },
  metadata: {
    title: 'workbook_sample.xlsx',
    mime_or_ext: 'xlsx',
    size_bytes: 2093,
  },
  fast_fingerprint: 'fp-office',
  canonical_key: null,
  last_anchor: null,
  zoom_scale: 1,
  view_state: null,
  open_ms: 8,
};

describe('OfficeViewer component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      tabs: [],
      activeDocId: null,
      viewerStates: {},
    });
  });

  it('renders spreadsheet Canvas grid, multi-sheet switching, cell formula bar, and copy', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'officeGetInfo').mockResolvedValue({
      kind: 'spreadsheet',
      title: 'workbook_sample.xlsx',
      format_ext: 'xlsx',
      has_complex_elements: false,
      sheets: [
        { index: 0, name: 'Summary', row_count: 3, col_count: 4 },
        { index: 1, name: 'Metrics', row_count: 3, col_count: 2 },
      ],
      docx_outline: [],
      slide_count: 0,
      slides: [],
      aspect_ratio: 1.777,
    });
    const openDefaultSpy = vi
      .spyOn(engineClient, 'openWithDefaultApp')
      .mockResolvedValue(undefined);
    const rangeSpy = vi
      .spyOn(engineClient, 'officeSheetRange')
      .mockImplementation(async (_docId, sheetIdx) =>
        sheetIdx === 0
          ? {
              sheet_index: 0,
              sheet_name: 'Summary',
              total_rows: 3,
              total_cols: 4,
              row_start: 0,
              col_start: 0,
              rows: [
                ['Category', 'Title', 'Count', 'Ratio'],
                ['Finance', '财务概览', '1280', '0.96'],
              ],
            }
          : {
              sheet_index: 1,
              sheet_name: 'Metrics',
              total_rows: 3,
              total_cols: 2,
              row_start: 0,
              col_start: 0,
              rows: [
                ['Metric', 'Value'],
                ['ColdStartMs', '180'],
              ],
            },
      );

    render(
      <I18nextProvider i18n={i18n}>
        <OfficeViewer
          tab={{
            ...baseOfficeTab,
            last_anchor: { kind: 'spreadsheet_cell', sheet: 'Summary', row: 1, col: 1 },
          }}
        />
      </I18nextProvider>,
    );

    expect(await screen.findByTestId('office-sheet-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('office-cell-ref')).toHaveTextContent('B2');
    expect(await screen.findByText('财务概览')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Metrics'));
    expect(await screen.findByText('Metric')).toBeInTheDocument();
    expect(rangeSpy).toHaveBeenCalledWith(40, 1, 0, expect.any(Number), 0, expect.any(Number));

    fireEvent.click(screen.getByTestId('office-open-default-btn'));
    expect(openDefaultSpy).toHaveBeenCalledWith(baseOfficeTab.uri);
  });

  it('renders DOCX outline via asset HTML stream, rewrites media URLs with nonce, and opens default app', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'officeGetInfo').mockResolvedValue({
      kind: 'docx',
      title: 'document_sample.docx',
      format_ext: 'docx',
      has_complex_elements: true,
      sheets: [],
      docx_outline: [{ title: 'Overview Heading', level: 1, paragraph_index: 0 }],
      slide_count: 0,
      slides: [],
      aspect_ratio: 1.777,
    });
    const fetchDocxSpy = vi
      .spyOn(engineClient, 'officeFetchDocxHtml')
      .mockResolvedValue(
        '<h1 id="ov-p-0">Overview Heading</h1><p id="ov-p-1"><img data-ov-media="img_rIdImg1" alt=""/></p>',
      );
    const openDefaultSpy = vi
      .spyOn(engineClient, 'openWithDefaultApp')
      .mockResolvedValue(undefined);

    render(
      <I18nextProvider i18n={i18n}>
        <OfficeViewer tab={{ ...baseOfficeTab, doc_id: 41, uri: 'file:///D:/offices/document.docx' }} />
      </I18nextProvider>,
    );

    expect(await screen.findByTestId('docx-outline-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('office-complex-notice')).toBeInTheDocument();
    const article = await screen.findByTestId('docx-content-article');
    expect(fetchDocxSpy).toHaveBeenCalledWith(41, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const img = article.querySelector('img');
    expect(img?.getAttribute('src')).toMatch(/\/office\/41\/media\/img_rIdImg1\?s=/);

    fireEvent.click(screen.getByTestId('office-open-default-btn'));
    expect(openDefaultSpy).toHaveBeenCalledWith('file:///D:/offices/document.docx');
  });

  it('renders PPTX slides navigation and legacy .doc boundary card with default-app action', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'officeGetInfo').mockResolvedValue({
      kind: 'pptx',
      title: 'slides_sample.pptx',
      format_ext: 'pptx',
      has_complex_elements: false,
      sheets: [],
      docx_outline: [],
      slide_count: 2,
      slides: [
        { slide_index: 0, title: 'Deck Intro' },
        { slide_index: 1, title: 'Summary Slide' },
      ],
      aspect_ratio: 16 / 9,
    });
    vi.spyOn(engineClient, 'officeGetSlide').mockImplementation(async (_docId, idx) => ({
      slide_index: idx,
      title: idx === 0 ? 'Deck Intro' : 'Summary Slide',
      html: `<h2 class="ov-slide-title">${idx === 0 ? 'Deck Intro' : 'Summary Slide'}</h2>`,
      aspect_ratio: 16 / 9,
    }));
    const openDefaultSpy = vi
      .spyOn(engineClient, 'openWithDefaultApp')
      .mockResolvedValue(undefined);

    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <OfficeViewer tab={{ ...baseOfficeTab, doc_id: 42, uri: 'file:///D:/offices/slides.pptx' }} />
      </I18nextProvider>,
    );

    expect(await screen.findByTestId('pptx-slide-stage')).toBeInTheDocument();
    expect(screen.getByText('Slide 1 / 2')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Next Slide'));
    expect(await screen.findByText('Slide 2 / 2')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('office-open-default-btn'));
    expect(openDefaultSpy).toHaveBeenCalledWith('file:///D:/offices/slides.pptx');
    unmount();

    vi.spyOn(engineClient, 'officeGetInfo').mockResolvedValue({
      kind: 'legacy_unsupported',
      title: 'legacy_sample.doc',
      format_ext: 'doc',
      has_complex_elements: true,
      sheets: [],
      docx_outline: [],
      slide_count: 0,
      slides: [],
      aspect_ratio: 1.777,
    });

    render(
      <I18nextProvider i18n={i18n}>
        <OfficeViewer tab={{ ...baseOfficeTab, doc_id: 43, uri: 'file:///D:/offices/legacy.doc' }} />
      </I18nextProvider>,
    );
    expect(await screen.findByTestId('office-legacy-card')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('office-open-default-btn'));
    expect(openDefaultSpy).toHaveBeenCalledWith('file:///D:/offices/legacy.doc');
  });
});
