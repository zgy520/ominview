-- OmniView V002: persist per-file, per-device viewer state JSON alongside reading anchor
ALTER TABLE reading_states ADD COLUMN view_state_json TEXT;
