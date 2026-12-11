export type ContentWidthMode = 'standard' | 'wide' | 'full';

import type { DocOpenResponse as DocOpenWireResponse } from '../generated/core';
export type { AnchorCoordinate, DocumentCapabilities, DocumentMetadata, JsonValue } from '../generated/core';

/** UI model after docClient explicitly narrows the wire's arbitrary JSON reading state. */
export type DocOpenResponse = Omit<DocOpenWireResponse, 'view_state'> & {
  view_state: Record<string, unknown> | null;
};

export interface WorkspaceSessionState {
  open_uris: string[];
  active_uri: string | null;
}

export type { DocBookmarkItem, RecentFileSummary } from '../generated/core';

export type EntitlementTier = 'free' | 'pro' | 'pro_ai_addon';

export interface EntitlementStatus {
  tier: EntitlementTier;
  offline_grace_active: boolean;
}

export interface AdSlotConfig {
  enabled: boolean;
  delay_ms: number;
  consent_required: boolean;
  payload_ready: boolean;
}

/** Tray icon texts in the active language; the desktop shell holds no dictionaries. */
export interface TrayLabels {
  tooltip: string;
  open: string;
  snapshot: string;
  quit: string;
}

export interface AppErrorPayload {
  code: string;
  params: Record<string, unknown>;
  recoverable: boolean;
}

export interface PluginStatus {
  plugin_id: string;
  installed: boolean;
  version: string | null;
  abi_version: number | null;
  policy: 'dynamic_download' | 'static_bundled' | 'host_native_bridge';
  entry_ready: boolean;
  sha256: string | null;
}

export type { EngineEvent as EngineEventPayload } from '../generated/core';
