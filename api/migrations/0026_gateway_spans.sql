-- Where the gateway's own time before a request reached its node went (src/spans.ts): JSON [[name, start, ms], ...],
-- both in ms from accepting the request. requests.queue_ms is the whole of it.
ALTER TABLE requests ADD COLUMN gw_spans TEXT;
