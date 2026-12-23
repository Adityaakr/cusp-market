-- CUSP gateway directory and request log (docs/spec.md section 11).

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'wallet',
  created_at INTEGER NOT NULL
);

CREATE TABLE api_keys (
  hash TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_used_at INTEGER
);
CREATE INDEX api_keys_account ON api_keys (account);

CREATE TABLE endpoints (
  signer TEXT NOT NULL,
  model TEXT NOT NULL,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  operator TEXT NOT NULL,
  manifest_root TEXT NOT NULL,
  quantization TEXT NOT NULL,
  context_length INTEGER NOT NULL,
  max_output INTEGER NOT NULL,
  supports TEXT NOT NULL DEFAULT '{}',
  price_in TEXT,
  price_out TEXT,
  price_cached TEXT,
  offer_version INTEGER,
  status TEXT NOT NULL,
  routable INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  tier TEXT NOT NULL DEFAULT 'signed',
  score_bps INTEGER NOT NULL DEFAULT 5000,
  capacity INTEGER NOT NULL DEFAULT 1,
  inflight INTEGER NOT NULL DEFAULT 0,
  ttft_p50_ms INTEGER,
  tps_p50 REAL,
  connected INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER NOT NULL,
  engine TEXT,
  gpu_class TEXT,
  faults INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (signer, model)
);
CREATE INDEX endpoints_model ON endpoints (model, connected, routable);
CREATE INDEX endpoints_provider ON endpoints (provider);

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  key_hash TEXT,
  provider TEXT,
  signer TEXT,
  model TEXT NOT NULL,
  status TEXT NOT NULL,
  billed_micro TEXT NOT NULL DEFAULT '0',
  provider_micro TEXT NOT NULL DEFAULT '0',
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  cached_tokens INTEGER,
  ttft_ms INTEGER,
  latency_ms INTEGER,
  receipt_hash TEXT,
  tier TEXT,
  receipt TEXT,
  countersig TEXT,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX requests_account ON requests (account, created_at);
CREATE INDEX requests_provider ON requests (provider, created_at);
CREATE INDEX requests_created ON requests (created_at);
