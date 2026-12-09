export type ContentWidthMode = 'standard' | 'wide' | 'full';

export type AnchorCoordinate =
  | { kind: 'text_byte_range'; start_byte: number; end_byte: number; line_hint?: number | null }
  | { kind: 'pdf_page_rect'; page_index: number; x: number; y: number; w: number; h: number }
  | { kind: 'epub_cfi'; spine_index: number; cfi: string }
  | { kind: 'spreadsheet_cell'; sheet: string; row: number; col: number }
  | { kind: 'office_paragraph'; section_id: string; paragraph_index: number }
  | { kind: 'media_timestamp'; start_ms: number; end_ms?: number | null }
  | { kind: 'web_selection'; css_selector: string; text_quote: string; url_fragment?: string | null }
  | { kind: 'custom'; format: string; payload: Record<string, unknown> };

export interface DocumentCapabilities {
  read: boolean;
  search: boolean;
  outline: boolean;
  text_extract: boolean;
  edit: boolean;
  export: boolean;
}

export interface DocumentMetadata {
  title: string;
  mime_or_ext: string;
  size_bytes: number | null;
}

export interface DocOpenResponse {
  doc_id: number;
  file_id: string;
  uri: string;
  viewer_kind: string;
  capabilities: DocumentCapabilities;
  metadata: DocumentMetadata;
  fast_fingerprint: string;
  canonical_key: string | null;
  last_anchor: AnchorCoordinate | null;
  zoom_scale?: number;
  view_state?: Record<string, unknown> | null;
  open_ms: number;
}

export interface WorkspaceSessionState {
  open_uris: string[];
  active_uri: string | null;
}

export interface DocBookmarkItem {
  id: string;
  title: string;
  anchor: AnchorCoordinate;
  preview: string | null;
  stale: boolean;
  created_at: number;
}

export interface RecentFileSummary {
  file_id: string;
  display_name: string;
  local_uri: string;
  mime_or_ext: string;
  file_size: number | null;
  last_opened_at: number;
}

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

export type EngineEventPayload =
  | { event: 'hash_computed'; file_id: string; canonical_key: string }
  | { event: 'plugin_download_progress'; plugin_id: string; received_bytes: number; total_bytes: number | null }
  | { event: 'search_hit_batch'; request_id: number; doc_id: number; anchors: AnchorCoordinate[] }
  | { event: 'sync_handoff_received'; file_id: string; source_device: string }
  | { event: 'plugin_crashed'; plugin_id: string; doc_id: number }
  | { event: 'document_external_modified'; doc_id: number; uri: string }
  | {
      event: 'viewer_event';
      doc_id: number;
      viewer_kind: string;
      topic: string;
      request_id: number | null;
      payload: Record<string, unknown>;
    };
