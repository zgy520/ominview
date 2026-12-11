import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TextViewer } from '../components/TextViewer';
import { initI18nWithManifest } from '../i18n';
import { engineClient } from '../services/engineClient';
import { useAppStore } from '../store/appStore';
import type { DocOpenResponse, TextTailPollResponse } from '../types/engine';

const logTab: DocOpenResponse = {
  doc_id: 301,
  file_id: 'log-1',
  uri: 'file:///D:/logs/service.log',
  viewer_kind: 'text',
  capabilities: {
    read: true,
    search: true,
    outline: false,
    text_extract: true,
    edit: false,
    export: false,
  },
  metadata: { title: 'service.log', mime_or_ext: 'log', size_bytes: 2048 },
  fast_fingerprint: 'fp-log-1',
  canonical_key: null,
  last_anchor: null,
  zoom_scale: 1,
  view_state: null,
  open_ms: 3,
};

describe('Slice P0: Log filter view, context expansion, level facets, and Smart Tail -F', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({ tabs: [], activeDocId: null, viewerStates: {} });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('switches Find -> Filter with regex/exclude/level facets, expands ±5 context, and jumps back to source line', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'onEngineEvent').mockResolvedValue(() => {});
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();
    vi.spyOn(engineClient, 'requestCancel').mockResolvedValue();
    vi.spyOn(engineClient, 'textSearch').mockResolvedValue();
    vi.spyOn(engineClient, 'textGetInfo').mockResolvedValue({
      encoding: 'UTF-8',
      detected_encoding: 'UTF-8',
      supported_encodings: ['UTF-8', 'GB18030'],
      total_lines: 6,
      indexing_complete: true,
      is_markdown: false,
      is_csv: false,
      file_size: 2048,
    });
    const viewportSpy = vi.spyOn(engineClient, 'textReadViewport').mockResolvedValue({
      start_line: 0,
      total_lines: 6,
      indexing_complete: true,
      lines: [
        {
          line_number: 0,
          byte_offset: 0,
          text: '2026-12-04T10:00:00Z INFO startup',
          truncated: false,
          total_line_bytes: 33,
        },
        {
          line_number: 3,
          byte_offset: 120,
          text: '2026-12-04T10:00:03Z ERROR timeout trace=t-9',
          truncated: false,
          total_line_bytes: 44,
        },
      ],
    });
    const filterApplySpy = vi.spyOn(engineClient, 'textFilterApply').mockResolvedValue({
      active: true,
      matched_lines: 1,
      scanned_lines: 6,
      level_counts: { error: 1, warn: 1, info: 3, debug: 1, other: 0 },
      truncated: false,
      attached_stack_lines: 0, scanning: false,
    });
    const filteredVpSpy = vi.spyOn(engineClient, 'textReadFilteredViewport').mockResolvedValue({
      start_index: 0,
      total_matched: 1,
      total_lines: 6,
      lines: [
        {
          line_number: 3,
          byte_offset: 120,
          text: '2026-12-04T10:00:03Z ERROR timeout trace=t-9',
          truncated: false,
          total_line_bytes: 44,
        },
      ],
    });
    const contextSpy = vi.spyOn(engineClient, 'textReadContextLines').mockResolvedValue([
      {
        line_number: 2,
        byte_offset: 80,
        text: '2026-12-04T10:00:02Z WARN retrying upstream',
        truncated: false,
        total_line_bytes: 43,
      },
      {
        line_number: 3,
        byte_offset: 120,
        text: '2026-12-04T10:00:03Z ERROR timeout trace=t-9',
        truncated: false,
        total_line_bytes: 44,
      },
      {
        line_number: 4,
        byte_offset: 165,
        text: '2026-12-04T10:00:04Z INFO fallback succeeded',
        truncated: false,
        total_line_bytes: 44,
      },
    ]);

    render(
      <I18nextProvider i18n={i18n}>
        <TextViewer tab={logTab} />
      </I18nextProvider>,
    );

    expect(await screen.findByText('2026-12-04T10:00:00Z INFO startup')).toBeInTheDocument();

    // Open search/filter bar via Ctrl+F
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    expect(await screen.findByTestId('text-search-filter-bar')).toBeInTheDocument();

    // Toggle regex, case-sensitivity, exclude, and ERROR level facet (auto-activates Filter)
    fireEvent.click(screen.getByTestId('search-regex-toggle'));
    fireEvent.click(screen.getByTestId('search-case-toggle'));
    fireEvent.change(screen.getByTestId('search-exclude-input'), {
      target: { value: 'health' },
    });
    fireEvent.change(screen.getByPlaceholderText('Find in document...'), {
      target: { value: 'timeout.*t-9' },
    });
    fireEvent.click(screen.getByTestId('level-facet-error'));

    await waitFor(() => {
      expect(filterApplySpy).toHaveBeenLastCalledWith(
        logTab.doc_id,
        {
          include: 'timeout.*t-9',
          exclude: 'health',
          case_sensitive: true,
          use_regex: true,
          levels: ['error'],
        },
        expect.any(Number),
      );
      expect(filteredVpSpy).toHaveBeenCalled();
    });

    expect(screen.getByTestId('filter-match-count')).toHaveTextContent('1 / 6 lines');

    // Expand ±5 context inline
    fireEvent.click(screen.getByTestId('context-toggle-3'));
    await waitFor(() => {
      expect(contextSpy).toHaveBeenCalledWith(logTab.doc_id, 3, 5, 5, 0, 8192);
    });
    const drawer = await screen.findByTestId('context-drawer-3');
    expect(within(drawer).getByText(/WARN retrying upstream/)).toBeInTheDocument();

    // Jump back to full source view at line 4 (0-indexed 3)
    viewportSpy.mockClear();
    fireEvent.click(screen.getByTestId('jump-source-3'));
    await waitFor(() => {
      expect(viewportSpy).toHaveBeenCalledWith(logTab.doc_id, 3, expect.any(Number), 0, 8192);
    });
  });

  it('supports Smart Tail -F auto-follow, auto-pause on upward scroll, resume, and rotation notice', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');

    vi.spyOn(engineClient, 'onEngineEvent').mockResolvedValue(() => {});
    vi.spyOn(engineClient, 'docSaveReadingState').mockResolvedValue();
    vi.spyOn(engineClient, 'textGetInfo').mockResolvedValue({
      encoding: 'UTF-8',
      detected_encoding: 'UTF-8',
      supported_encodings: ['UTF-8'],
      total_lines: 120,
      indexing_complete: true,
      is_markdown: false,
      is_csv: false,
      file_size: 6400,
    });
    vi.spyOn(engineClient, 'textReadViewport').mockResolvedValue({
      start_line: 0,
      total_lines: 120,
      indexing_complete: true,
      lines: [
        {
          line_number: 0,
          byte_offset: 0,
          text: '2026-12-04T10:00:00Z INFO line-1',
          truncated: false,
          total_line_bytes: 32,
        },
      ],
    });

    let pollCount = 0;
    const pollSpy = vi
      .spyOn(engineClient, 'textPollTail')
      .mockImplementation(async (): Promise<TextTailPollResponse> => {
        pollCount += 1;
        if (pollCount === 1) {
          return {
            kind: 'appended',
            total_lines: 125,
            added_lines: 5,
            file_size: 6700,
            filtered_total_lines: null,
          };
        }
        return {
          kind: 'rotated',
          total_lines: 2,
          added_lines: 2,
          file_size: 120,
          filtered_total_lines: null,
        };
      });

    render(
      <I18nextProvider i18n={i18n}>
        <TextViewer tab={logTab} />
      </I18nextProvider>,
    );

    expect(await screen.findByText('2026-12-04T10:00:00Z INFO line-1')).toBeInTheDocument();

    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId('tail-toggle-btn'));

    // User scrolls up to read history -> Smart Tail auto-pauses
    const scroller = screen.getByTestId('text-virtual-scroller');
    scroller.scrollTop = 10;
    fireEvent.scroll(scroller);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(650);
    });
    expect(pollSpy).toHaveBeenCalledTimes(1);

    const pausedBanner = screen.getByTestId('tail-paused-banner');
    expect(pausedBanner).toHaveTextContent('Paused');
    expect(pausedBanner).toHaveTextContent('+5 lines');

    // Click Resume -> hides paused banner
    fireEvent.click(screen.getByTestId('tail-resume-btn'));
    expect(screen.queryByTestId('tail-paused-banner')).not.toBeInTheDocument();

    // Next tick detects file rotation -> displays rotation notice
    await act(async () => {
      await vi.advanceTimersByTimeAsync(650);
    });
    expect(screen.getByTestId('tail-event-notice')).toHaveTextContent('Log file rotated');
  });
});
