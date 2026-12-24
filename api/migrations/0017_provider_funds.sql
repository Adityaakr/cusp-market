-- One-click devnet funds for a new provider's wallet (POST /v1/providers/:provider/fund, src/onboarding.ts).
CREATE TABLE IF NOT EXISTS provider_funds (
  provider TEXT NOT NULL,
  at INTEGER NOT NULL,
  ip_hash TEXT NOT NULL,
  usdc_micro TEXT NOT NULL,
  lamports INTEGER NOT NULL,
  signature TEXT
);
CREATE INDEX IF NOT EXISTS provider_funds_provider ON provider_funds (provider, at);
CREATE INDEX IF NOT EXISTS provider_funds_ip ON provider_funds (ip_hash, at);
CREATE INDEX IF NOT EXISTS provider_funds_at ON provider_funds (at);
-- The faucet key's last balance reading, for the low-balance alert on /v1/status. One row.
CREATE TABLE IF NOT EXISTS provider_faucet (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lamports INTEGER NOT NULL,
  usdc_micro TEXT NOT NULL,
  low INTEGER NOT NULL,
  checked_at INTEGER NOT NULL
);
