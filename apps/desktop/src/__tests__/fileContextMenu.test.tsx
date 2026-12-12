import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { initI18nWithManifest } from '../i18n';
import { engineClient } from '../services/engineClient';
import { useAppStore } from '../store/appStore';
import type { DocOpenResponse, RecentFileSummary } from '../types/engine';
import { PRELOAD_TIMEOUT_MS, preloadViewers } from './support/preloadViewers';

const tabReport: DocOpenResponse = {
  doc_id: 1,
  file_id: 'f-report',
  uri: 'file:///D:/docs/report.pdf',
  viewer_kind: 'pdf',
  capabilities: {
    read: true,
    search: true,
    outline: true,
    text_extract: true,
    edit: false,
    export: false,
  },
  metadata: { title: 'report.pdf', mime_or_ext: 'pdf', size_bytes: 2048 },
  fast_fingerprint: 'fp-1',
  canonical_key: null,
  last_anchor: null,
  zoom_scale: 1,
  view_state: null,
  open_ms: 5,
};

const tabNotes: DocOpenResponse = {
  doc_id: 2,
  file_id: 'f-notes',
  uri: 'file:///D:/docs/notes.md',
  viewer_kind: 'text',
  capabilities: {
    read: true,
    search: true,
    outline: false,
    text_extract: true,
    edit: false,
    export: false,
  },
  metadata: { title: 'notes.md', mime_or_ext: 'md', size_bytes: 512 },
  fast_fingerprint: 'fp-2',
  canonical_key: null,
  last_anchor: null,
  zoom_scale: 1,
  view_state: null,
  open_ms: 2,
};

const recentEpub: RecentFileSummary = {
  file_id: 'f-recent',
  display_name: 'recent.epub',
  local_uri: 'file:///D:/docs/recent.epub',
  mime_or_ext: 'epub',
  file_size: 4096,
  last_opened_at: 1700000000,
};

describe('File tab and recent card right-click context menu', () => {
  // The app loads viewers lazily; see preloadViewers.
  beforeAll(() => preloadViewers('text', 'pdf'), PRELOAD_TIMEOUT_MS);

  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      tabs: [tabReport, tabNotes],
      activeDocId: null,
      recentFiles: [recentEpub],
      lastError: null,
    });
  });

  it('reveals containing folder from tab and recent card context menus and closes on Escape', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    vi.spyOn(engineClient, 'docListRecent').mockResolvedValue([recentEpub]);
    vi.spyOn(engineClient, 'docClose').mockResolvedValue(undefined);
    const revealSpy = vi
      .spyOn(engineClient, 'revealInFileManager')
      .mockResolvedValue(undefined);
    const openDefaultSpy = vi
      .spyOn(engineClient, 'openWithDefaultApp')
      .mockResolvedValue(undefined);

    render(
      <I18nextProvider i18n={i18n}>
        <App />
      </I18nextProvider>,
    );

    const notesTabBtn = await screen.findByText('notes.md');
    fireEvent.contextMenu(notesTabBtn);

    const menu = await screen.findByTestId('file-context-menu');
    expect(menu).toBeInTheDocument();
    expect(screen.getByText('Open Containing Folder')).toBeInTheDocument();
    expect(screen.getByText('Open with Default App')).toBeInTheDocument();
    expect(screen.getByText('Close Tab')).toBeInTheDocument();
    expect(screen.getByText('Close Other Tabs')).toBeInTheDocument();
    expect(screen.getByText('Close All Tabs')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Open Containing Folder'));
    await waitFor(() => {
      expect(revealSpy).toHaveBeenCalledWith('file:///D:/docs/notes.md');
    });
    expect(screen.queryByTestId('file-context-menu')).not.toBeInTheDocument();

    // Opening on report.pdf tab and dismissing with Escape
    fireEvent.contextMenu(screen.getByText('report.pdf'));
    expect(await screen.findByTestId('file-context-menu')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('file-context-menu')).not.toBeInTheDocument();

    // Right-clicking Home recent file card opens menu with Open Containing Folder
    const recentCard = await screen.findByText('recent.epub');
    fireEvent.contextMenu(recentCard);
    expect(await screen.findByTestId('file-context-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Open Containing Folder'));
    await waitFor(() => {
      expect(revealSpy).toHaveBeenCalledWith('file:///D:/docs/recent.epub');
    });

    fireEvent.contextMenu(screen.getByText('report.pdf'));
    fireEvent.click(await screen.findByTestId('ctx-open-default-app-btn'));
    await waitFor(() => {
      expect(openDefaultSpy).toHaveBeenCalledWith('file:///D:/docs/report.pdf');
    });
  });

  it('does not re-open a second file picker dialog when the user cancels pickFileUris', async () => {
    const i18n = await initI18nWithManifest(undefined, undefined, 'en');
    vi.spyOn(engineClient, 'docListRecent').mockResolvedValue([]);
    const multiSpy = vi.spyOn(engineClient, 'pickFileUris').mockResolvedValue([]);
    const singleSpy = vi.spyOn(engineClient, 'pickFileUri').mockResolvedValue(null);

    render(
      <I18nextProvider i18n={i18n}>
        <App />
      </I18nextProvider>,
    );

    const openBtn = await screen.findByText('Open Files');
    fireEvent.click(openBtn);

    await waitFor(() => {
      expect(multiSpy).toHaveBeenCalledTimes(1);
    });
    expect(singleSpy).not.toHaveBeenCalled();
  });
});
