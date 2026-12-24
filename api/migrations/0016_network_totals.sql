-- All-time network totals, kept as counters beside the requests log (one row, id 1). Every logged request adds to
-- them in the same batch that writes its row (network.ts countRequest), and no job ever deletes from this table or
-- from requests (test/retention.test.ts), so the all-time figures on /v1/network/stats only ever grow.
-- Seeded from the requests already logged; tokens_served counts answered requests only.
CREATE TABLE IF NOT EXISTS network_totals (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  requests INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  tokens_served INTEGER NOT NULL DEFAULT 0,
  billed_micro INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER
);

INSERT OR IGNORE INTO network_totals (id, requests, ok, prompt_tokens, completion_tokens, tokens_served, billed_micro, first_at)
SELECT 1, COUNT(*), COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0), COALESCE(SUM(prompt_tokens), 0), COALESCE(SUM(completion_tokens), 0),
  COALESCE(SUM(CASE WHEN status = 'ok' THEN COALESCE(prompt_tokens, 0) + COALESCE(completion_tokens, 0) ELSE 0 END), 0), COALESCE(SUM(CAST(billed_micro AS INTEGER)), 0), MIN(created_at)
FROM requests;
