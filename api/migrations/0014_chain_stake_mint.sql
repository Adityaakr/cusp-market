-- The mint of each chain provider's stake vault (the settlement mint or one allowed with allow_stake_mint).
ALTER TABLE chain_providers ADD COLUMN stake_mint TEXT;
