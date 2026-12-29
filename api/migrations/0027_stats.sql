-- The public figures of GET /v1/stats (api/src/stats): what is read from Solana, and what the gateway did not keep yet.

-- Every transaction of the CUSP program, oldest first by rowid. `kind` is the program instruction it carries (snake case,
-- as in the IDL); null until the transaction itself has been read.
CREATE TABLE IF NOT EXISTS chain_txs (
  signature TEXT PRIMARY KEY,
  slot INTEGER NOT NULL,
  at INTEGER NOT NULL,                -- block time, unix ms
  ok INTEGER NOT NULL,
  kind TEXT,
  signer TEXT,                        -- the account that signed for the instruction
  amount_micro TEXT,                  -- the USDC it moved, where the instruction says so
  tries INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS chain_txs_unread ON chain_txs (tries) WHERE kind IS NULL;

-- Request counts of a UTC day that has ended, so a day's rows are added up once. Rebuilt when flags change (src/traffic.ts).
CREATE TABLE IF NOT EXISTS stats_days (
  day TEXT PRIMARY KEY,
  body TEXT NOT NULL
);
-- 'body': the last computed answer. 'chain': when the program was last read.
CREATE TABLE IF NOT EXISTS stats_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  at INTEGER NOT NULL
);

-- How often each provider was online when the cron looked, per UTC day.
CREATE TABLE IF NOT EXISTS provider_uptime (
  day TEXT NOT NULL,
  provider TEXT NOT NULL,
  checks INTEGER NOT NULL DEFAULT 0,
  online INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider)
);

-- The wallet app an account signed in with, once per UTC day. Only counts of it leave the gateway.
CREATE TABLE IF NOT EXISTS wallet_signins (
  day TEXT NOT NULL,
  account TEXT NOT NULL,
  wallet_type TEXT NOT NULL,
  PRIMARY KEY (day, account, wallet_type)
);

-- Wallets CUSP runs that are not in internal_accounts, mostly providers: they buy little or nothing, so the traffic flag never met them. They are
-- shown as CUSP's own on /stats, never as users or outside providers.
CREATE TABLE IF NOT EXISTS ops_wallets (
  account TEXT PRIMARY KEY,
  note TEXT NOT NULL
);
INSERT OR IGNORE INTO ops_wallets (account, note) VALUES
  ('3jcR1k85FSPLLg4s4B6QC61rT7VqMGRSSFEtq277vdJA', 'provider: demo run'),
  ('waMJQhumXYF42HpxQiQtdcoaa8S2GRtxWMK1wgTXQjE', 'provider: video run'),
  ('ALtbnxYAuAPLDGJdZkbJjY311AKZ2xCWewPD26S6xN7S', 'provider: Circle USDC stake test'),
  ('51dighiTwnMmGCmvBn6J5gdsZFjPykznASiDtPfnSouT', 'provider: node proof'),
  ('AQrDBaYXocTMwjuJmCe9ARej2gnu7NwDseqwpzNPzEk3', 'provider: community model end-to-end test'),
  ('GbmSYW8PYNAqdPQSYtkBvrb1dseJ22vhY2qgaiCFQnJy', 'provider: onboarding test'),
  ('F8LXqXkiSsKCh8Za5gvY2yvSHJqF4rD8W3eXnNH17pvx', 'provider: site onboarding proof'),
  ('9FqEpeK4QYcbqa7zvHpkK8oFLxHguFM5RRJ5ePwQWBDA', 'provider: program integration test'),
  ('DfSUL3tmR7ezZC3uQHfn4Wn9h2zUQY2PRANJQinSLcHg', 'provider: program integration test'),
  ('7g9jXY1irAwV37WR2KdxyTjX2oD3qeDCfC7q1rQVfNgR', 'provider: release check'),
  ('9VjiE2naxYWSc1JZ89mdtbBEopD6EX2ibME3t7Li8gc8', 'provider: the CUSP team''s own node'),
  ('2BZC2geMwfhaRTVG2foMbDvj4SG2nuGyPvauFDbVrwE1', 'program owner: set-up and the model catalogue'),
  ('H1UyxFpzxUN3MbcJxjE31tyMJuPTQLwuFtGsnkwjRAsu', 'model claim and royalty test');
