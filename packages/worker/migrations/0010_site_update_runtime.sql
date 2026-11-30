-- Additive expand-only runtime configuration table for self-contained Cloudflare Worker upgrades.
-- Preserves siteConfig, archive mode, and enabled built-in plugins across 1-click Versions API deploys.

CREATE TABLE IF NOT EXISTS site_runtime_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  site_config_json TEXT NOT NULL,
  worker_options_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
