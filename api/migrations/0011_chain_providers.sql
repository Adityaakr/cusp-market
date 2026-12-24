-- Providers registered on the CUSP program (docs/spec.md sections 5 and 8), synced from chain: the gateway takes an
-- outside provider's status, receipt keys and prices from these rows (house providers still come from HOUSE_PROVIDERS).
CREATE TABLE IF NOT EXISTS chain_providers (
  provider TEXT PRIMARY KEY,          -- the provider authority
  name TEXT NOT NULL,
  status TEXT NOT NULL,               -- registered | probation | active | suspended | exiting (as on chain)
  stake_micro TEXT NOT NULL,
  signers TEXT NOT NULL,              -- JSON array of registered receipt keys
  offers TEXT NOT NULL,               -- JSON { modelId: { priceIn, priceOut, priceCached, version, manifestRoot } }, active offers only
  synced_at INTEGER NOT NULL
);
