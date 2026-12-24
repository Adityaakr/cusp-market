-- Daily credit claims (POST /v1/credits/faucet): the top-up for wallets whose starter credits ran out or never came.
CREATE TABLE faucet_claims (
  account TEXT NOT NULL,
  at INTEGER NOT NULL,
  ip_hash TEXT NOT NULL,
  amount_micro TEXT NOT NULL
);
CREATE INDEX faucet_claims_account ON faucet_claims (account, at);
CREATE INDEX faucet_claims_ip ON faucet_claims (ip_hash, at);
CREATE INDEX faucet_claims_at ON faucet_claims (at);
