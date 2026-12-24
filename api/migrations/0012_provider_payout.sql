-- The mint a provider is paid in (leg 2). A provider without a row is paid in the primary mint (LEG2_MINT).
CREATE TABLE IF NOT EXISTS provider_payout (
  provider TEXT PRIMARY KEY,
  mint TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
