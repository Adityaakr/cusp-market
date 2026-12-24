-- The last SOL reading of each key that pays the gateway's Solana fees (operator, leg-2 treasury, lifecycle), for
-- /v1/status and the low-balance alert; airdrop_at is the last devnet airdrop asked for that key.
CREATE TABLE IF NOT EXISTS fee_payers (
  name TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  lamports INTEGER NOT NULL,
  low INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER NOT NULL,
  airdrop_at INTEGER,
  airdrop TEXT
);
