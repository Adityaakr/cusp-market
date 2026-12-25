-- Agents on chain (docs/agent-wallets.md, "On chain"): an API key whose owner registered it on the Solana Agent Registry.
-- The agent's public key, which is also its registry id. Set only once the registration is read back from chain.
ALTER TABLE api_keys ADD COLUMN agent_key TEXT;
ALTER TABLE api_keys ADD COLUMN registered_at INTEGER;
-- The registration's transaction, for an explorer link.
ALTER TABLE api_keys ADD COLUMN register_tx TEXT;
-- The policy hash and the revocation as last read from chain, and when.
ALTER TABLE api_keys ADD COLUMN chain_policy_hash TEXT;
ALTER TABLE api_keys ADD COLUMN chain_revoked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE api_keys ADD COLUMN chain_read_at INTEGER;
CREATE UNIQUE INDEX api_keys_agent_key ON api_keys (agent_key) WHERE agent_key IS NOT NULL;

-- Payment channels an agent signs for: its budget, held on chain. Kept after they close, so its spend stays whole.
CREATE TABLE agent_channels (
  channel TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  account TEXT NOT NULL,
  mint TEXT,
  deposit_micro TEXT NOT NULL DEFAULT '0',
  created_at INTEGER NOT NULL
);
CREATE INDEX agent_channels_key ON agent_channels (key_hash, created_at);

-- An agent's spend log and its public record read requests by key, whichever account or channel paid.
CREATE INDEX requests_key ON requests (key_hash, created_at) WHERE key_hash IS NOT NULL;
