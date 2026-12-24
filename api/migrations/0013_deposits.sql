-- Credit top-ups: one row per deposit transaction, credited once (credited_at is the claim).
CREATE TABLE IF NOT EXISTS deposits (
  signature TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  mint TEXT NOT NULL,
  amount_micro TEXT NOT NULL,
  slot INTEGER,
  block_time INTEGER,
  created_at INTEGER NOT NULL,
  credited_at INTEGER
);
CREATE INDEX IF NOT EXISTS deposits_account ON deposits (account, created_at);
