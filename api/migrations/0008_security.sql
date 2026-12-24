-- Sign-in challenges that were used, so a captured message and signature cannot open a second session (swept by the cron).
CREATE TABLE signin_nonces (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

-- Sessions issued before this moment (unix ms) are refused: POST /v1/auth/signout sets it.
ALTER TABLE accounts ADD COLUMN sessions_from INTEGER;

-- What a key may spend per UTC day, micro-USDC; null leaves only the account's own cap.
ALTER TABLE api_keys ADD COLUMN daily_cap_micro TEXT;
