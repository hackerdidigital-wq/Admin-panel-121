-- Aegis Enterprise Console — Universal Multi-App Products, Offers & Store Sync Migration
-- Adds dedicated app_products table strictly scoped by app_id & package_name (40 tables total).

CREATE TABLE IF NOT EXISTS app_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES connected_apps(id) ON DELETE CASCADE,
  package_name TEXT NOT NULL DEFAULT '',
  product_uid TEXT NOT NULL,
  slug TEXT NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'product',
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'general',
  price_cents INTEGER NOT NULL DEFAULT 0,
  offer_price_cents INTEGER,
  offer_label TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  stock INTEGER,
  status TEXT NOT NULL DEFAULT 'draft',
  image_url TEXT NOT NULL DEFAULT '',
  image_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
  gallery_urls TEXT NOT NULL DEFAULT '[]',
  is_featured INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  metadata TEXT NOT NULL DEFAULT '{}',
  published_at INTEGER,
  deleted_at INTEGER,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE UNIQUE INDEX IF NOT EXISTS app_products_app_uid_unique_idx
  ON app_products(app_id, product_uid);
CREATE UNIQUE INDEX IF NOT EXISTS app_products_app_slug_unique_idx
  ON app_products(app_id, slug);
CREATE INDEX IF NOT EXISTS app_products_app_status_idx
  ON app_products(app_id, status, sort_order);
CREATE INDEX IF NOT EXISTS app_products_pkg_status_idx
  ON app_products(lower(package_name), status, category);
