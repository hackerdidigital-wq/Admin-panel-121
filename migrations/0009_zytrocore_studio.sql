-- Zytrocore Digital Studio — Candy Mind Match Control Layer
-- Additive migration: adds 3 isolated tables (49 -> 52). Zero changes to existing tables or data.

CREATE TABLE IF NOT EXISTS studio_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER REFERENCES connected_apps(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'indian_festival',
  status TEXT NOT NULL DEFAULT 'draft',
  scheduling_mode TEXT NOT NULL DEFAULT 'auto',
  manual_override INTEGER NOT NULL DEFAULT 0,
  starts_at INTEGER,
  ends_at INTEGER,
  priority INTEGER NOT NULL DEFAULT 10,
  theme_key TEXT NOT NULL DEFAULT '',
  primary_color TEXT NOT NULL DEFAULT '#FF4081',
  accent_color TEXT NOT NULL DEFAULT '#FFD54F',
  badge_text TEXT NOT NULL DEFAULT 'EVENT',
  banner_title TEXT NOT NULL DEFAULT '',
  banner_message TEXT NOT NULL DEFAULT '',
  cta_label TEXT NOT NULL DEFAULT 'Play Now',
  action_type TEXT NOT NULL DEFAULT 'PLAY',
  action_target TEXT NOT NULL DEFAULT '',
  background_asset_id INTEGER,
  logo_asset_id INTEGER,
  banner_asset_id INTEGER,
  reward_json TEXT NOT NULL DEFAULT '{}',
  notification_title TEXT NOT NULL DEFAULT '',
  notification_body TEXT NOT NULL DEFAULT '',
  region_tag TEXT NOT NULL DEFAULT 'global',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS studio_events_app_cat_idx ON studio_events(app_id, category, status);
CREATE INDEX IF NOT EXISTS studio_events_schedule_idx ON studio_events(starts_at, ends_at);

CREATE TABLE IF NOT EXISTS studio_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER REFERENCES connected_apps(id) ON DELETE CASCADE,
  file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  asset_type TEXT NOT NULL DEFAULT 'banner',
  url TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'image/png',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  width_px INTEGER,
  height_px INTEGER,
  alt_text TEXT NOT NULL DEFAULT '',
  client_support TEXT NOT NULL DEFAULT 'requires_apk_update',
  version_tag TEXT NOT NULL DEFAULT 'v1',
  status TEXT NOT NULL DEFAULT 'active',
  replaces_asset_id INTEGER,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS studio_assets_app_type_idx ON studio_assets(app_id, asset_type, status);

CREATE TABLE IF NOT EXISTS studio_config_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  revision_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER REFERENCES connected_apps(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL DEFAULT 1,
  label TEXT NOT NULL DEFAULT '',
  change_summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  diff_json TEXT NOT NULL DEFAULT '[]',
  validation_json TEXT NOT NULL DEFAULT '{}',
  verify_status TEXT NOT NULL DEFAULT 'unverified',
  verify_sha256 TEXT NOT NULL DEFAULT '',
  verify_at INTEGER,
  verify_details_json TEXT NOT NULL DEFAULT '{}',
  rollback_of_id INTEGER,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  published_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  published_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS studio_revisions_app_status_idx ON studio_config_revisions(app_id, status, revision_number DESC);
