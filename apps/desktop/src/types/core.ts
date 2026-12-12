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

export type {
  AdSlotConfig,
  DocBookmarkItem,
  EntitlementStatus,
  EntitlementTier,
  PluginPolicy,
  PluginStatus,
  RecentFileSummary,
} from '../generated/core';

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

export type { EngineEvent as EngineEventPayload } from '../generated/core';
