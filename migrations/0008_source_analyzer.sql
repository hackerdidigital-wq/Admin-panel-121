-- Aegis Enterprise Console — AI-Powered Source Code Analyzer & Dynamic Admin Panel
-- Additive migration: adds 8 isolated per-app tables (41 -> 49). Zero changes to existing tables.

CREATE TABLE IF NOT EXISTS app_source_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER REFERENCES connected_apps(id) ON DELETE CASCADE,
  draft_name TEXT NOT NULL DEFAULT '',
  draft_package_name TEXT NOT NULL DEFAULT '',
  draft_description TEXT NOT NULL DEFAULT '',
  version_label TEXT NOT NULL DEFAULT 'src-1',
  original_filename TEXT NOT NULL DEFAULT '',
  archive_sha256 TEXT NOT NULL DEFAULT '',
  compressed_bytes INTEGER NOT NULL DEFAULT 0,
  uncompressed_bytes INTEGER NOT NULL DEFAULT 0,
  detected_root TEXT NOT NULL DEFAULT '',
  detected_platform TEXT NOT NULL DEFAULT 'android',
  detected_package_name TEXT NOT NULL DEFAULT '',
  detected_version_name TEXT NOT NULL DEFAULT '',
  detected_version_code INTEGER,
  total_entries INTEGER NOT NULL DEFAULT 0,
  extracted_files_count INTEGER NOT NULL DEFAULT 0,
  ignored_entries_count INTEGER NOT NULL DEFAULT 0,
  blocked_entries_count INTEGER NOT NULL DEFAULT 0,
  storage_backend TEXT NOT NULL DEFAULT 'd1_text',
  status TEXT NOT NULL DEFAULT 'uploading',
  is_active INTEGER NOT NULL DEFAULT 0,
  upload_chunks_received INTEGER NOT NULL DEFAULT 0,
  upload_total_chunks INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS app_source_snapshots_app_idx ON app_source_snapshots(app_id, created_at DESC);
CREATE INDEX IF NOT EXISTS app_source_snapshots_status_idx ON app_source_snapshots(status);

CREATE TABLE IF NOT EXISTS app_source_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id INTEGER NOT NULL REFERENCES app_source_snapshots(id) ON DELETE CASCADE,
  app_id INTEGER REFERENCES connected_apps(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'source_text',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  line_count INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  is_text INTEGER NOT NULL DEFAULT 1,
  is_truncated INTEGER NOT NULL DEFAULT 0,
  storage_key TEXT NOT NULL DEFAULT '',
  content_text TEXT NOT NULL DEFAULT '',
  symbols_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE UNIQUE INDEX IF NOT EXISTS app_source_files_snap_path_idx ON app_source_files(snapshot_id, relative_path);
CREATE INDEX IF NOT EXISTS app_source_files_snap_cat_idx ON app_source_files(snapshot_id, category);

CREATE TABLE IF NOT EXISTS app_analysis_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_uid TEXT NOT NULL UNIQUE,
  snapshot_id INTEGER NOT NULL REFERENCES app_source_snapshots(id) ON DELETE CASCADE,
  app_id INTEGER REFERENCES connected_apps(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'hybrid',
  model TEXT NOT NULL DEFAULT 'deterministic',
  status TEXT NOT NULL DEFAULT 'queued',
  progress_percent INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'Queued',
  tokens_estimated INTEGER NOT NULL DEFAULT 0,
  report_json TEXT NOT NULL DEFAULT '{}',
  integration_audit_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  started_at INTEGER,
  completed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS app_analysis_runs_snap_idx ON app_analysis_runs(snapshot_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_feature_inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id INTEGER NOT NULL REFERENCES app_source_snapshots(id) ON DELETE CASCADE,
  app_id INTEGER REFERENCES connected_apps(id) ON DELETE CASCADE,
  feature_key TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'feature',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'hardcoded',
  confidence REAL NOT NULL DEFAULT 0.8,
  verified_citation_count INTEGER NOT NULL DEFAULT 0,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  existing_api_match TEXT NOT NULL DEFAULT '',
  missing_api_spec TEXT NOT NULL DEFAULT '',
  control_type TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE UNIQUE INDEX IF NOT EXISTS app_feature_inventory_snap_key_idx ON app_feature_inventory(snapshot_id, feature_key);
CREATE INDEX IF NOT EXISTS app_feature_inventory_app_idx ON app_feature_inventory(app_id);

CREATE TABLE IF NOT EXISTS app_control_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposal_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER REFERENCES connected_apps(id) ON DELETE CASCADE,
  snapshot_id INTEGER NOT NULL REFERENCES app_source_snapshots(id) ON DELETE CASCADE,
  feature_key TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'control',
  control_type TEXT NOT NULL DEFAULT 'module',
  honesty_status TEXT NOT NULL DEFAULT 'proposal_only_not_wired',
  target_system TEXT NOT NULL DEFAULT 'module',
  description TEXT NOT NULL DEFAULT '',
  ui_schema_json TEXT NOT NULL DEFAULT '{}',
  integration_bundle_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'proposed',
  approved_module_id INTEGER REFERENCES app_modules(id) ON DELETE SET NULL,
  approved_collection_id INTEGER REFERENCES app_collections(id) ON DELETE SET NULL,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS app_control_proposals_app_idx ON app_control_proposals(app_id, status);
CREATE INDEX IF NOT EXISTS app_control_proposals_snap_idx ON app_control_proposals(snapshot_id);

CREATE TABLE IF NOT EXISTS app_source_diffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES connected_apps(id) ON DELETE CASCADE,
  base_snapshot_id INTEGER REFERENCES app_source_snapshots(id) ON DELETE SET NULL,
  target_snapshot_id INTEGER NOT NULL REFERENCES app_source_snapshots(id) ON DELETE CASCADE,
  added_files_count INTEGER NOT NULL DEFAULT 0,
  modified_files_count INTEGER NOT NULL DEFAULT 0,
  removed_files_count INTEGER NOT NULL DEFAULT 0,
  added_features_json TEXT NOT NULL DEFAULT '[]',
  modified_features_json TEXT NOT NULL DEFAULT '[]',
  removed_features_json TEXT NOT NULL DEFAULT '[]',
  api_changes_json TEXT NOT NULL DEFAULT '[]',
  breaking_warnings_json TEXT NOT NULL DEFAULT '[]',
  controls_to_update_json TEXT NOT NULL DEFAULT '[]',
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS app_source_diffs_app_idx ON app_source_diffs(app_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_ai_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER NOT NULL REFERENCES connected_apps(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'user',
  message TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  proposal_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'info',
  execution_result_json TEXT NOT NULL DEFAULT '{}',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  applied_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  applied_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS app_ai_actions_app_idx ON app_ai_actions(app_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_deployments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  deployment_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER NOT NULL REFERENCES connected_apps(id) ON DELETE CASCADE,
  snapshot_id INTEGER REFERENCES app_source_snapshots(id) ON DELETE SET NULL,
  action_type TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  backup_id INTEGER REFERENCES backups(id) ON DELETE SET NULL,
  before_state_json TEXT NOT NULL DEFAULT '{}',
  after_state_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'applied',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS app_deployments_app_idx ON app_deployments(app_id, created_at DESC);
