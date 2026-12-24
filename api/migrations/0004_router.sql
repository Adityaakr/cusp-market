-- Router inputs measured by the gateway (docs/spec.md section 10, "Routing"; section 11).

-- Per endpoint: moving averages of the gateway's measurements, kept by ProviderConnection (readiness is `phase`, 0003).
ALTER TABLE endpoints ADD COLUMN prefill_tps REAL;
ALTER TABLE endpoints ADD COLUMN decode_gap_ms REAL;
ALTER TABLE endpoints ADD COLUMN gap_p95_ms REAL;

-- Per request: the gateway's own timing, independent of what the node signs.
ALTER TABLE requests ADD COLUMN queue_ms INTEGER;
ALTER TABLE requests ADD COLUMN gw_ttft_ms INTEGER;
ALTER TABLE requests ADD COLUMN gw_total_ms INTEGER;
ALTER TABLE requests ADD COLUMN gap_mean_ms REAL;
ALTER TABLE requests ADD COLUMN stall_p95_ms INTEGER;
ALTER TABLE requests ADD COLUMN prefix_blocks INTEGER;
ALTER TABLE requests ADD COLUMN hedged INTEGER NOT NULL DEFAULT 0;

-- Prefix-cache index: which node recently served a prompt prefix (or a buyer's session) for a model.
CREATE TABLE prefix_routes (
  model TEXT NOT NULL,
  hash TEXT NOT NULL,
  signer TEXT NOT NULL,
  depth INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (model, hash, signer)
);
CREATE INDEX prefix_routes_at ON prefix_routes (at);
