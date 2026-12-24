-- Spending rules per API key (src/keys/policy.ts), next to daily_cap_micro (0008). NULL means no rule.
-- What the key may spend over its whole life, micro-USDC.
ALTER TABLE api_keys ADD COLUMN total_cap_micro TEXT;
-- JSON array of catalogue ids the key may use.
ALTER TABLE api_keys ADD COLUMN allowed_models TEXT;
-- JSON { prompt?, completion? }: the most it pays, USD per 1M tokens, fees included.
ALTER TABLE api_keys ADD COLUMN max_price TEXT;
-- The model that answers when none of the models a request names can.
ALTER TABLE api_keys ADD COLUMN backup_model TEXT;
