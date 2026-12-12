import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { CORE_COMMANDS, type JsonValue } from '../generated/core';
import type {
  AdSlotConfig,
  EngineEventPayload,
  EntitlementStatus,
  PluginStatus,
  TrayLabels,
} from '../types/core';
import { invokeCoreCommand } from './coreContractClient';
import { isTauriRuntime } from './transport';

export const systemClient = {
  async takeLaunchFileUri(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>('take_launch_file_uri');
  },

  async pickFileUri(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>('pick_file_uri');
  },

  async pickFileUris(): Promise<string[]> {
    if (!isTauriRuntime()) return [];
    return invoke<string[]>('pick_file_uris');
  },

  async openExternalUrl(url: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('open_external_url', { url });
  },

  async revealInFileManager(uri: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('reveal_in_file_manager', { uri });
  },

  async windowMinimize(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('window_minimize');
  },

  async windowToggleMaximize(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('window_toggle_maximize');
  },

  async windowClose(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('window_close');
  },

  /** Hides the main window to the system tray. `false` means there is no tray to hide to. */
  async windowHideToTray(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('window_hide_to_tray');
  },

  /** Creates the tray icon on the first call and sets its texts on every call. */
  async traySetLabels(labels: TrayLabels): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('tray_set_labels', { labels });
  },

  async pluginStatus(pluginId: string): Promise<PluginStatus> {
    return invokeCoreCommand(CORE_COMMANDS.pluginStatus, { pluginId });
  },

  async pluginInstall(
    pluginId: string,
    localSourceUri: string | null = null,
  ): Promise<PluginStatus> {
    return invokeCoreCommand(CORE_COMMANDS.pluginInstall, { pluginId, localSourceUri });
  },

  async entitlementStatus(): Promise<EntitlementStatus> {
    if (!isTauriRuntime()) {
      return { tier: 'free', offline_grace_active: false };
    }
    return invokeCoreCommand(CORE_COMMANDS.entitlementStatus);
  },

  async entitlementApplyToken(tokenJson: string): Promise<EntitlementStatus> {
    return invokeCoreCommand(CORE_COMMANDS.entitlementApplyToken, { tokenJson });
  },

  async entitlementClearToken(): Promise<EntitlementStatus> {
    return invokeCoreCommand(CORE_COMMANDS.entitlementClearToken);
  },

  async prefsGet(key: string): Promise<JsonValue | null> {
    if (!isTauriRuntime()) return null;
    return invokeCoreCommand(CORE_COMMANDS.prefsGet, { key });
  },

  async prefsSet(key: string, value: unknown): Promise<void> {
    if (!isTauriRuntime()) return;
    const normalized = JSON.parse(JSON.stringify({ value: value ?? null })) as { value: JsonValue };
    await invokeCoreCommand(CORE_COMMANDS.prefsSet, { key, value: normalized.value });
  },

  async adSlotConfig(): Promise<AdSlotConfig> {
    if (!isTauriRuntime()) {
      return { enabled: true, delay_ms: 1500, consent_required: false, payload_ready: true };
    }
    return invokeCoreCommand(CORE_COMMANDS.adSlotConfig);
  },

  async onOpenExternalUri(handler: (uri: string) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<string>('omniview://open-external-uri', (e) => {
      handler(e.payload);
    });
  },

  async onDragState(handler: (dragging: boolean) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<boolean>('omniview://drag-state', (e) => {
      handler(Boolean(e.payload));
    });
  },

  async onEngineEvent(handler: (event: EngineEventPayload) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<EngineEventPayload>('omniview://engine-event', (e) => {
      handler(e.payload);
    });
  },

  async onCloseRequested(handler: () => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen('omniview://close-requested', () => {
      handler();
    });
  },

  /** Fires when "Quit" is chosen from the tray menu. */
  async onQuitRequested(handler: () => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen('omniview://quit-requested', () => {
      handler();
    });
  },
};
