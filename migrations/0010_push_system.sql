-- Additive migration 0010: Scalable FCM Push Notification System & In-App Inbox
-- Does NOT modify or delete existing production data, credentials, or tables.

CREATE TABLE IF NOT EXISTS push_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER NOT NULL REFERENCES connected_apps(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  token_value TEXT NOT NULL,
  token_preview TEXT NOT NULL DEFAULT '',
  external_user_id TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'android',
  app_version TEXT NOT NULL DEFAULT '',
  version_code INTEGER NOT NULL DEFAULT 0,
  device_model TEXT NOT NULL DEFAULT '',
  locale TEXT NOT NULL DEFAULT '',
  topics_json TEXT NOT NULL DEFAULT '[]',
  notifications_granted INTEGER,
  opt_in_system INTEGER NOT NULL DEFAULT 1,
  opt_in_events INTEGER NOT NULL DEFAULT 1,
  opt_in_promotions INTEGER NOT NULL DEFAULT 1,
  is_admin_test_device INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  last_error_code TEXT NOT NULL DEFAULT '',
  last_error_at INTEGER,
  last_seen_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE UNIQUE INDEX IF NOT EXISTS push_devices_app_token_hash_idx
  ON push_devices(app_id, token_hash);
CREATE INDEX IF NOT EXISTS push_devices_app_status_id_idx
  ON push_devices(app_id, status, id);
CREATE INDEX IF NOT EXISTS push_devices_app_user_idx
  ON push_devices(app_id, external_user_id);

CREATE TABLE IF NOT EXISTS push_campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER NOT NULL REFERENCES connected_apps(id) ON DELETE CASCADE,
  event_id INTEGER REFERENCES studio_events(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  image_url TEXT NOT NULL DEFAULT '',
  deep_link TEXT NOT NULL DEFAULT '',
  screen TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  external_url TEXT NOT NULL DEFAULT '',
  channel_id TEXT NOT NULL DEFAULT 'candy_mind_match_alerts',
  category TEXT NOT NULL DEFAULT 'announcement',
  send_push INTEGER NOT NULL DEFAULT 1,
  send_in_app INTEGER NOT NULL DEFAULT 1,
  target_mode TEXT NOT NULL DEFAULT 'all_eligible',
  target_device_id INTEGER REFERENCES push_devices(id) ON DELETE SET NULL,
  target_topic TEXT NOT NULL DEFAULT 'all_users',
  segment_filter_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',
  scheduled_at INTEGER,
  expires_at INTEGER,
  auto_event_enabled INTEGER NOT NULL DEFAULT 0,
  event_trigger_type TEXT NOT NULL DEFAULT '',
  cursor_device_id INTEGER NOT NULL DEFAULT 0,
  eligible_count INTEGER NOT NULL DEFAULT 0,
  accepted_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  invalid_token_count INTEGER NOT NULL DEFAULT 0,
  permission_denied_count INTEGER NOT NULL DEFAULT 0,
  opted_out_count INTEGER NOT NULL DEFAULT 0,
  in_app_notification_id INTEGER,
  error_summary TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  started_at INTEGER,
  completed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE UNIQUE INDEX IF NOT EXISTS push_campaigns_idempotency_idx
  ON push_campaigns(app_id, idempotency_key) WHERE idempotency_key != '';
CREATE INDEX IF NOT EXISTS push_campaigns_app_status_sched_idx
  ON push_campaigns(app_id, status, scheduled_at);

CREATE TABLE IF NOT EXISTS push_delivery_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES push_campaigns(id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES push_devices(id) ON DELETE SET NULL,
  token_preview TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'accepted',
  http_status INTEGER NOT NULL DEFAULT 0,
  fcm_message_id TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  attempt_count INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS push_delivery_logs_campaign_idx
  ON push_delivery_logs(campaign_id, status, id);

CREATE TABLE IF NOT EXISTS in_app_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_uid TEXT NOT NULL UNIQUE,
  app_id INTEGER NOT NULL REFERENCES connected_apps(id) ON DELETE CASCADE,
  campaign_id INTEGER REFERENCES push_campaigns(id) ON DELETE SET NULL,
  event_id INTEGER REFERENCES studio_events(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  image_url TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'announcement',
  deep_link TEXT NOT NULL DEFAULT '',
  screen TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  external_url TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 10,
  expires_at INTEGER,
  published_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX IF NOT EXISTS in_app_notifications_app_pub_idx
  ON in_app_notifications(app_id, active, published_at DESC);

CREATE TABLE IF NOT EXISTS in_app_notification_reads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_id INTEGER NOT NULL REFERENCES in_app_notifications(id) ON DELETE CASCADE,
  user_key TEXT NOT NULL,
  read_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE UNIQUE INDEX IF NOT EXISTS in_app_reads_notif_user_idx
  ON in_app_notification_reads(notification_id, user_key);
CREATE INDEX IF NOT EXISTS in_app_reads_user_idx
  ON in_app_notification_reads(user_key);
