-- The node engine's own load (StatusFrame.stats): requests waiting in its queue and KV cache use (null: not reported).
ALTER TABLE endpoints ADD COLUMN queued INTEGER NOT NULL DEFAULT 0;
ALTER TABLE endpoints ADD COLUMN kv_usage REAL;
