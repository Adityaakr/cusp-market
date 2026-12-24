-- Abuse controls: which network (HMAC of the client IP, never the IP itself) created each account, so starter
-- credits can be limited per network per day.
ALTER TABLE accounts ADD COLUMN ip_hash TEXT;
CREATE INDEX accounts_ip ON accounts (ip_hash, created_at);
