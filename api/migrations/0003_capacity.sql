-- Engine readiness per endpoint, and the capacity plan (docs/spec.md section 5, "Warm capacity").
ALTER TABLE endpoints ADD COLUMN phase TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE endpoints ADD COLUMN phase_since INTEGER;
ALTER TABLE endpoints ADD COLUMN cold_start_ms INTEGER;

-- Requests turned away because no ready provider had room, per model and minute. `requests` never sees these.
CREATE TABLE capacity_shed (
  model TEXT NOT NULL,
  minute INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (model, minute)
);

-- The latest plan per model, rewritten by the cron.
CREATE TABLE capacity_plan (
  model TEXT PRIMARY KEY,
  desired_nodes INTEGER NOT NULL,
  raised_at INTEGER NOT NULL,
  plan TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
