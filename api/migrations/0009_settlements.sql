-- On-chain settlement history for GET /v1/network/ledger: every PaymentsOps pass records the transactions it sent.
-- leg 1: buyer channels claimed (settled) or sealed into the vault; leg 2: provider channels opened, topped up, distributed.
CREATE TABLE settlements (
  signature TEXT NOT NULL,
  kind TEXT NOT NULL,
  leg INTEGER NOT NULL,
  at INTEGER NOT NULL,
  channels INTEGER NOT NULL,
  channel TEXT,
  amount_micro TEXT NOT NULL DEFAULT '0',
  PRIMARY KEY (signature, kind)
);
CREATE INDEX settlements_at ON settlements (at);
CREATE INDEX settlements_channel ON settlements (channel, at);
