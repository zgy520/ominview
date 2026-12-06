-- OmniView V001 initial schema (sync-ready decoupled global identity & device bindings)

CREATE TABLE IF NOT EXISTS schema_migrations (
    version     INTEGER PRIMARY KEY,
    applied_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
    id               TEXT PRIMARY KEY,
    fast_fingerprint TEXT,
    canonical_key    TEXT UNIQUE,
    blake3_hash      TEXT,
    file_size        INTEGER,
    mime_or_ext      TEXT NOT NULL,
    display_name     TEXT NOT NULL,
    hlc_ts           TEXT NOT NULL,
    deleted_at_hlc   TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_fast_fp ON files(fast_fingerprint);
CREATE INDEX IF NOT EXISTS idx_files_hash ON files(blake3_hash);

CREATE TABLE IF NOT EXISTS device_file_bindings (
    device_id       TEXT NOT NULL,
    file_id         TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    uri_scheme      TEXT NOT NULL,
    local_uri       TEXT NOT NULL,
    last_seen_at    INTEGER NOT NULL,
    PRIMARY KEY (device_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_bindings_uri ON device_file_bindings(device_id, local_uri);
CREATE INDEX IF NOT EXISTS idx_bindings_scheme ON device_file_bindings(uri_scheme);

CREATE TABLE IF NOT EXISTS reading_states (
    file_id         TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    device_id       TEXT NOT NULL,
    anchor_json     TEXT NOT NULL,
    zoom_scale      REAL DEFAULT 1.0,
    hlc_ts          TEXT NOT NULL,
    last_opened_at  INTEGER NOT NULL,
    PRIMARY KEY (file_id, device_id)
);

CREATE TABLE IF NOT EXISTS bookmarks (
    id              TEXT PRIMARY KEY,
    file_id         TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    device_id       TEXT NOT NULL,
    title           TEXT NOT NULL,
    anchor_json     TEXT NOT NULL,
    hlc_ts          TEXT NOT NULL,
    deleted_at_hlc  TEXT,
    created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS preferences (
    key             TEXT PRIMARY KEY,
    scope           TEXT NOT NULL CHECK (scope IN ('device_local', 'global_sync')),
    device_id       TEXT NOT NULL,
    value_json      TEXT NOT NULL,
    hlc_ts          TEXT NOT NULL,
    updated_at      INTEGER NOT NULL
);
