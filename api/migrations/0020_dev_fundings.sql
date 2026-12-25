-- Daily funding of model developers' vaults (api/src/royalty/vaults.ts): one row per (usage day, model build) moved
-- into its DevVault by fund_dev_vaults. The day's usage root and leaf file sit in anchors (kind 'usage').
CREATE TABLE IF NOT EXISTS dev_fundings (
  epoch INTEGER NOT NULL,
  manifest_root TEXT NOT NULL,
  amount_micro TEXT NOT NULL,
  requests INTEGER NOT NULL,
  signature TEXT,
  funded_at INTEGER NOT NULL,
  PRIMARY KEY (epoch, manifest_root)
);
