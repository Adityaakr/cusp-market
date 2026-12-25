-- Referral rewards (src/referrals/config.ts has every number, src/referrals/rewards.ts the rules). Paid out of CUSP's fee.

-- Set by the cron while the invited provider is on probation and short of the requests its referral needs: the router
-- then prefers it in a near tie (routing/route.ts STARTER_WEIGHT).
ALTER TABLE referrals ADD COLUMN starter INTEGER NOT NULL DEFAULT 0;

-- Where one referral's rewards stand.
CREATE TABLE IF NOT EXISTS referral_rewards (
  invitee TEXT PRIMARY KEY,
  active_at INTEGER,                  -- when the invited provider was first seen past probation: its fee rebate starts
  started_at INTEGER,                 -- when it was past probation and over the token threshold: the referrer's share starts
  ends_at INTEGER,
  stopped_at INTEGER,                 -- set once, for good: the verifier flagged the provider, or both look like one owner
  stop_reason TEXT,
  worked_at INTEGER NOT NULL DEFAULT 0
);

-- Every request the verifier passed, once: counted, or left out with the reason. Rewards are in 1/10000 micro-USDC, so
-- a request too small to earn a whole micro-USDC still adds up.
CREATE TABLE IF NOT EXISTS referral_work (
  request_id TEXT PRIMARY KEY,
  invitee TEXT NOT NULL,
  account TEXT NOT NULL,
  at INTEGER NOT NULL,                -- when the request was served
  tokens INTEGER NOT NULL,
  billed_micro INTEGER NOT NULL,
  basis_micro INTEGER NOT NULL,       -- what the invited provider earned
  fee_micro INTEGER NOT NULL,         -- what CUSP's fee on it was: share plus rebate never pass it
  share_e4 INTEGER NOT NULL DEFAULT 0,
  rebate_e4 INTEGER NOT NULL DEFAULT 0,
  left_out TEXT,
  voided_at INTEGER,                  -- refunded or flagged later: taken back from the next payouts
  void_reason TEXT
);
CREATE INDEX IF NOT EXISTS referral_work_invitee ON referral_work (invitee, at);
CREATE INDEX IF NOT EXISTS referral_work_account ON referral_work (account);

-- One transfer per wallet per UTC day, and what it is made of.
CREATE TABLE IF NOT EXISTS referral_payouts (
  id TEXT PRIMARY KEY,
  payee TEXT NOT NULL,
  day INTEGER NOT NULL,               -- work served before this UTC day began
  amount_micro INTEGER NOT NULL,
  signature TEXT,                     -- recorded before the transaction is sent, so it is never sent twice
  last_valid_height INTEGER,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  UNIQUE (payee, day)
);
CREATE TABLE IF NOT EXISTS referral_payout_lines (
  payout TEXT NOT NULL,
  invitee TEXT NOT NULL,
  role TEXT NOT NULL,                 -- referrer (the share) | invited (the fee rebate)
  day INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  basis_micro INTEGER NOT NULL,
  amount_micro INTEGER NOT NULL,      -- negative when work already paid for was taken back
  PRIMARY KEY (invitee, role, day)
);

-- Who funded a wallet, read from chain, to tell independent buyers from the referrer's or the provider's own.
CREATE TABLE IF NOT EXISTS wallet_origins (
  wallet TEXT PRIMARY KEY,            -- a wallet, or a payment channel (its payer is then the only funder)
  funders TEXT NOT NULL,              -- JSON array of wallets
  checked_at INTEGER NOT NULL
);

-- A provider's own Solana Agent Registry (8004) entry, checked on chain to belong to its wallet.
CREATE TABLE IF NOT EXISTS provider_agents (
  provider TEXT PRIMARY KEY,
  asset TEXT NOT NULL,
  linked_at INTEGER NOT NULL
);
-- The "referred a provider who graduated" record written to the referrer's entry for each counted referral.
CREATE TABLE IF NOT EXISTS referral_records (
  invitee TEXT PRIMARY KEY,
  asset TEXT NOT NULL,
  outcome TEXT NOT NULL,              -- the exact JSON the record's file hash commits to
  hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS referral_records_hash ON referral_records (hash);
