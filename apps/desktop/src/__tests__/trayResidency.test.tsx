import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { initI18nWithManifest } from '../i18n';
import { engineClient } from '../services/engineClient';
import { useAppStore } from '../store/appStore';

/**
 * Renders the shell and waits until startup has finished: the tray texts are sent only after
 * the saved preferences are applied and the close / quit listeners are registered.
 */
async function renderShell() {
  const labelsSpy = vi.spyOn(engineClient, 'traySetLabels').mockResolvedValue();
  const i18n = await initI18nWithManifest(undefined, undefined, 'en');
  render(
    <I18nextProvider i18n={i18n}>
      <App />
    </I18nextProvider>,
  );
  await waitFor(() => {
    expect(labelsSpy).toHaveBeenCalled();
  });
  return { i18n, labelsSpy };
}

function clickWindowClose() {
  fireEvent.click(within(screen.getByTestId('app-titlebar')).getByLabelText('Close'));
}

describe('tray residency: closing hides the window, quitting ends the app', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      tabs: [],
      activeDocId: null,
      viewerStates: {},
      recentFiles: [],
      lastError: null,
      zenMode: false,
    });
  });

  it('saves state, hides to the tray instead of closing, and can do so again', async () => {
    const order: string[] = [];
    vi.spyOn(engineClient, 'prefsSet').mockImplementation(async (key) => {
      order.push(`prefs:${key}`);
    });
    const hideSpy = vi.spyOn(engineClient, 'windowHideToTray').mockImplementation(async () => {
      order.push('hide');
      return true;
    });
    const closeSpy = vi.spyOn(engineClient, 'windowClose').mockResolvedValue();
    await renderShell();

    clickWindowClose();
    await waitFor(() => {
      expect(hideSpy).toHaveBeenCalledTimes(1);
    });
    expect(order).toContain('prefs:workspace_session');
    expect(order.indexOf('prefs:workspace_session')).toBeLessThan(order.indexOf('hide'));

    // Still running in the tray: the next close has to work too.
    clickWindowClose();
    await waitFor(() => {
      expect(hideSpy).toHaveBeenCalledTimes(2);
    });
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['reports no tray icon', async () => false],
    [
      'fails',
      async (): Promise<boolean> => {
        throw new Error('ipc unavailable');
      },
    ],
  ])('closes for real when hiding %s', async (_case, hide) => {
    const hideSpy = vi.spyOn(engineClient, 'windowHideToTray').mockImplementation(hide);
    const closeSpy = vi.spyOn(engineClient, 'windowClose').mockResolvedValue();
    await renderShell();

    clickWindowClose();
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(hideSpy).toHaveBeenCalledTimes(1);
  });

  it('closes for real when the saved preference turns close-to-tray off', async () => {
    vi.spyOn(engineClient, 'prefsGet').mockImplementation(async (key) =>
      key === 'close_to_tray' ? (false as never) : null,
    );
    const prefsSetSpy = vi.spyOn(engineClient, 'prefsSet').mockResolvedValue();
    const hideSpy = vi.spyOn(engineClient, 'windowHideToTray').mockResolvedValue(true);
    const closeSpy = vi.spyOn(engineClient, 'windowClose').mockResolvedValue();
    await renderShell();

    clickWindowClose();
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(prefsSetSpy).toHaveBeenCalledWith('workspace_session', expect.anything());
    expect(hideSpy).not.toHaveBeenCalled();
  });

  it('persists the settings toggle and applies it to the next close', async () => {
    const prefsSetSpy = vi.spyOn(engineClient, 'prefsSet').mockResolvedValue();
    const hideSpy = vi.spyOn(engineClient, 'windowHideToTray').mockResolvedValue(true);
    const closeSpy = vi.spyOn(engineClient, 'windowClose').mockResolvedValue();
    await renderShell();

    fireEvent.click(screen.getByLabelText('Subscription & Ad Privacy'));
    const toggle = await screen.findByTestId('close-to-tray-toggle');
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(prefsSetSpy).toHaveBeenCalledWith('close_to_tray', false);
    });
    expect(screen.getByTestId('close-to-tray-toggle')).not.toBeChecked();
    fireEvent.click(within(screen.getByTestId('entitlement-modal')).getByText('Close'));

    clickWindowClose();
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(hideSpy).not.toHaveBeenCalled();
  });

  it('saves state and closes when Quit is chosen from the tray menu', async () => {
    let requestQuit: (() => void) | undefined;
    vi.spyOn(engineClient, 'onQuitRequested').mockImplementation(async (handler) => {
      requestQuit = handler;
      return () => {};
    });
    const order: string[] = [];
    vi.spyOn(engineClient, 'prefsSet').mockImplementation(async (key) => {
      order.push(`prefs:${key}`);
    });
    const hideSpy = vi.spyOn(engineClient, 'windowHideToTray').mockResolvedValue(true);
    const closeSpy = vi.spyOn(engineClient, 'windowClose').mockImplementation(async () => {
      order.push('close');
    });
    await renderShell();
    expect(requestQuit).toBeDefined();

    act(() => {
      requestQuit?.();
    });
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(order).toContain('prefs:workspace_session');
    expect(order.indexOf('prefs:workspace_session')).toBeLessThan(order.indexOf('close'));
    expect(hideSpy).not.toHaveBeenCalled();
  });

  it('sends the tray texts in the active language and again after switching it', async () => {
    const { labelsSpy } = await renderShell();
    expect(labelsSpy).toHaveBeenLastCalledWith({
      tooltip: 'OmniView',
      open: 'Open OmniView',
      snapshot: 'Capture Snapshot',
      quit: 'Quit',
    });

    fireEvent.click(screen.getByText('View'));
    fireEvent.click(await screen.findByText('简体中文'));
    await waitFor(() => {
      expect(labelsSpy).toHaveBeenLastCalledWith({
        tooltip: 'OmniView',
        open: '打开 OmniView',
        snapshot: '截图',
        quit: '退出',
      });
    });
  });
});
