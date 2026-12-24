-- Hourly receipts anchors (api/src/anchor/receipts.ts): one row per ended hour that held billed receipts.
CREATE TABLE anchors (
  kind TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  root TEXT,
  count INTEGER NOT NULL,
  uri TEXT,
  leaves_hash TEXT,
  leaves TEXT NOT NULL,
  signature TEXT,
  posted_at INTEGER NOT NULL,
  PRIMARY KEY (kind, epoch)
);
