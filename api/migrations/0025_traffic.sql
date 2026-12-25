-- Whose traffic a request is, for the public speed figures (api/src/traffic.ts):
--   NULL        somebody using CUSP
--   'internal'  CUSP's own: release checks, the verifier, live tests, demo and capture runs
--   'warm'      a keep-warm request the gateway sent itself (api/src/capacity/keep-warm.ts)
-- Speed is measured over the first kind only. Internal requests were really answered, so they stay in the request and
-- token counts; keep-warm ones are left out of those too.
ALTER TABLE requests ADD COLUMN traffic TEXT;
CREATE INDEX requests_traffic ON requests (created_at) WHERE traffic IS NULL;

-- Accounts whose requests are CUSP's own, set with POST /v1/admin/internal-accounts. A pay-per-request payer is
-- listed as it is logged: 'x402:<wallet>'.
CREATE TABLE internal_accounts (
  account TEXT PRIMARY KEY,
  note TEXT,
  added_at INTEGER NOT NULL
);
