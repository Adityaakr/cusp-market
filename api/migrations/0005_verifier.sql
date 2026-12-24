-- The verifier's side of the api (verifier/src/api/contract.ts; docs/spec.md section 6).

-- What the feed needs per request beyond the receipt: the manifest and offer billed, and how a failure looked.
ALTER TABLE requests ADD COLUMN manifest_root TEXT;
ALTER TABLE requests ADD COLUMN offer TEXT;
ALTER TABLE requests ADD COLUMN error_status INTEGER;
ALTER TABLE requests ADD COLUMN below_capacity INTEGER;

-- The hashed request fields and the assembled answer, for recounts and scoring. Kept 7 days.
CREATE TABLE request_bodies (
  id TEXT PRIMARY KEY,
  request TEXT NOT NULL,
  response TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX request_bodies_created ON request_bodies (created_at);

-- Every report the verifier posts, idempotent by id.
CREATE TABLE verifier_reports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL,
  provider TEXT,
  model TEXT,
  manifest_root TEXT,
  body TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX verifier_reports_provider ON verifier_reports (provider, kind, at);
CREATE INDEX verifier_reports_kind ON verifier_reports (kind, at);

-- Single-use nonces of x-cusp-verifier requests (120 s skew window; swept by the cron).
CREATE TABLE verifier_nonces (
  nonce TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
