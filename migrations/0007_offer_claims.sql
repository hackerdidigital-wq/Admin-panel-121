-- Aegis Enterprise Console — Per-User Offer Claim State (Minimal Schema Diff)
-- Enforces server-side claim-to-expire and per-user cooldown state for Candy Mind Match offers.

CREATE TABLE IF NOT EXISTS app_offer_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES connected_apps(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES app_products(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  claim_count INTEGER NOT NULL DEFAULT 1,
  claimed_at_ms INTEGER NOT NULL,
  cooldown_until_ms INTEGER,
  next_offer_at_ms INTEGER,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE UNIQUE INDEX IF NOT EXISTS app_offer_claims_app_prod_user_idx
  ON app_offer_claims(app_id, product_id, user_id);

CREATE INDEX IF NOT EXISTS app_offer_claims_app_user_idx
  ON app_offer_claims(app_id, user_id);
