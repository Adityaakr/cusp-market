-- Provider referrals (src/referrals): each provider's invite code, who registered through whose invite, and the
-- networks that opened an invite link. Nothing here moves money: a referral is only tracked, and counts once the
-- invited provider has finished probation and served enough correct requests to real buyers.

-- One invite code per provider, made when the provider first asks for its link.
CREATE TABLE IF NOT EXISTS referral_codes (
  provider TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  ip_hash TEXT NOT NULL,              -- the network that made the code, to spot an invite to oneself
  created_at INTEGER NOT NULL
);

-- Who invited whom. A wallet is invited at most once, and the row never changes hands.
CREATE TABLE IF NOT EXISTS referrals (
  invitee TEXT PRIMARY KEY,           -- the invited provider's wallet (its authority)
  referrer TEXT NOT NULL,
  code TEXT NOT NULL,
  ip_hash TEXT NOT NULL,              -- the network the invite was accepted from
  claimed_at INTEGER NOT NULL,
  excluded TEXT,                      -- why it can never count: same_network | same_node; set once, never cleared
  counted_at INTEGER                  -- when it first met the bar
);
CREATE INDEX IF NOT EXISTS referrals_referrer ON referrals (referrer, claimed_at);

-- Networks that opened an invite link, one row each: the "opened" figure on the referrals panel.
CREATE TABLE IF NOT EXISTS referral_opens (
  code TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (code, ip_hash)
);
