-- Agent wallets (docs/agent-wallets.md): more rules per API key, next to 0018's. NULL means no rule.
-- The most one request may cost, micro-USDC.
ALTER TABLE api_keys ADD COLUMN request_cap_micro TEXT;
-- JSON array of provider ids or names that may serve the key.
ALTER TABLE api_keys ADD COLUMN allowed_providers TEXT;
-- The lowest verification tier an endpoint may have (routing/route.ts TIERS).
ALTER TABLE api_keys ADD COLUMN min_tier TEXT;
-- Requests the key may start per rolling minute.
ALTER TABLE api_keys ADD COLUMN rate_limit_per_min INTEGER;
-- Unix ms after which the key is refused.
ALTER TABLE api_keys ADD COLUMN expires_at INTEGER;
-- A request whose worst case is above this needs the owner's approval, micro-USDC.
ALTER TABLE api_keys ADD COLUMN approval_above_micro TEXT;
-- Set while the owner has paused the key (unix ms), NULL when it runs.
ALTER TABLE api_keys ADD COLUMN paused_at INTEGER;

-- The account-wide kill switch: every key of the account is refused while set (unix ms).
ALTER TABLE accounts ADD COLUMN agents_stopped_at INTEGER;

-- Every request an agent key was refused by one of its rules: the refusal half of its spend log.
CREATE TABLE agent_refusals (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  code TEXT NOT NULL,
  rule TEXT,
  model TEXT,
  needed_micro TEXT,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX agent_refusals_key ON agent_refusals (key_hash, created_at);
CREATE INDEX agent_refusals_account ON agent_refusals (account, created_at);

-- Requests above a key's approval threshold, waiting for or decided by the owner. Bound to one key and one body.
CREATE TABLE agent_approvals (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  -- sha256 hex of the request body the approval covers.
  body_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  -- The worst case asked for: the most the approved request may cost, micro-USDC.
  needed_micro TEXT NOT NULL,
  -- pending, approved or denied; used_at marks one spent.
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  used_at INTEGER,
  expires_at INTEGER NOT NULL
);
CREATE INDEX agent_approvals_account ON agent_approvals (account, status, created_at);
CREATE INDEX agent_approvals_key ON agent_approvals (key_hash, created_at);
