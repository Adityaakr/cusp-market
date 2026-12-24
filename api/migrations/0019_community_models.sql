-- Models a provider publishes from its own machine (docs/spec.md section 10, "Community models"; src/catalog/community.ts).
-- A row is written only for a node whose receipt key the provider's wallet registered on chain. It is listed while
-- that wallet has an offer for the fingerprint on chain (chain_providers.offers).
CREATE TABLE IF NOT EXISTS community_models (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  provider TEXT NOT NULL,
  -- sha256 of the weights file: the manifest root of the offer and of every receipt.
  fingerprint TEXT NOT NULL,
  name TEXT NOT NULL,
  base TEXT,
  architecture TEXT,
  format TEXT NOT NULL,
  file TEXT,
  size_bytes INTEGER,
  quantization TEXT NOT NULL,
  context_length INTEGER NOT NULL,
  max_output INTEGER NOT NULL,
  supports TEXT NOT NULL,
  -- What the provider's node measured when it published.
  measured_tps REAL,
  measured_ttft_ms INTEGER,
  measured_mem_mib INTEGER,
  measured_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS community_models_build ON community_models (provider, fingerprint);
CREATE INDEX IF NOT EXISTS community_models_handle ON community_models (handle);
ALTER TABLE endpoints ADD COLUMN community INTEGER NOT NULL DEFAULT 0;
