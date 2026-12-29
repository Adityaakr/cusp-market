/** The body of `GET /v1/stats` (api/src/stats/build.ts computes it; components/stats shows it). Types only. */

/** A count by whose it is: people using CUSP, and CUSP's own checks, tests and nodes. */
export interface Split {
  users: number;
  cusp: number;
}
export interface Total extends Split {
  total: number;
}
/** Micro-USDC as strings of digits, split the same way. */
export interface Money {
  users: string;
  cusp: string;
  total: string;
}

/** p95 is null under 20 samples: it would only be the slowest one or two. */
export interface Latency {
  p50_ms: number | null;
  p95_ms: number | null;
  n: number;
}
export interface Speed {
  /** The provider's signed time from receiving a request to its first token. */
  first_token: Latency;
  /** The provider's signed time for the whole answer. */
  whole_answer: Latency;
}

export type MovedKey = "deposits" | "buyers_settled" | "provider_channels" | "providers_paid" | "stakes" | "dev_vaults" | "provider_grants" | "referral_payouts";
export type PayMode = "credits" | "x402" | "channel";
/** `wallet_signins.wallet_type`. */
export type WalletType = "phantom" | "solflare" | "backpack" | "nightly" | "passkey" | "browser" | "email" | "other";

export interface RangeStats {
  /** First and last UTC day, both included. */
  from: string;
  to: string;
  gateway: {
    requests: Total;
    succeeded: Total;
    /** Of users' requests; null when there were none. */
    success_rate: number | null;
    tokens: { input: Split; output: Split; cached: Split; total: Total };
    /** What buyers were billed, and where it went. */
    billed: Money;
    provider_earnings: Money;
    cusp_fee: Money;
    model_developers: Money;
    paid_with: Record<PayMode, Split>;
    receipts_signed: Total;
    /** Users' requests only, as every public speed figure of CUSP. */
    latency: Speed & { end_to_end: Latency };
    /** Accounts and paying wallets that sent a request. */
    buyers: Split;
    /** Requests the gateway sent itself to keep a model warm: in no other figure. */
    keep_warm: number;
    free_credits_claimed: { claims: Total; micro: Money };
  };
  onchain: {
    transactions: Total & { failed: number };
    by_kind: ({ kind: string } & Total)[];
    moved: { rows: { key: MovedKey; count: number; micro: Money }[]; total: Money };
    /** Hourly receipt roots, and the receipts under them. */
    receipt_roots: number;
    receipts_anchored: number;
    providers_registered: Split;
  };
  wallets: {
    seen: Total;
    /** Users' wallets that did something in the period: signed in, sent a request or signed a transaction. */
    active: number;
    new: number;
    returning: number;
    deposited: number;
    signed_in_with: { type: WalletType; wallets: number }[];
  };
  verification: { audits: number; admissions: number; incidents: number };
  models: ({ model: string; requests: Split; tokens: Split; billed_micro: string; success_rate: number | null } & Speed)[];
  providers: ({
    provider: string;
    name: string;
    cusp: boolean;
    /** The status on chain; "house" for a node CUSP configures, "unregistered" for one that never registered. */
    status: string;
    online: boolean;
    uptime: number | null;
    uptime_checks: number;
    requests: Split;
    tokens: Split;
    earned_micro: string;
    stake_micro: string | null;
  } & Speed)[];
}

export interface FeedItem {
  signature: string;
  at: number;
  slot: number | null;
  kind: string;
  signer: string | null;
  amount_micro: string | null;
  ok: boolean;
  cusp: boolean;
}

export interface StatsBody {
  generated_at: string;
  cluster: string;
  program_id: string;
  launch: { at: string; slot: number; signature: string } | null;
  /** When the program was last read, and how many of its transactions still have to be opened to know their kind. */
  chain: { read_at: string | null; unread: number };
  now: {
    providers: { registered: Split; online: Split };
    nodes_online: number;
    endpoints_online: number;
    models_online: number;
    models_listed: number;
    community_models: number;
    staked: Money;
    api_keys: Total;
    agents_on_chain: number;
    accounts: Total;
    wallet_types_since: string | null;
    uptime_since: string | null;
  };
  ranges: { all: RangeStats; "30d": RangeStats; "7d": RangeStats };
  daily: { day: string; requests: Split; tokens: Split; transactions: Split; new_wallets: number }[];
  feed: FeedItem[];
  notes: Record<string, string>;
}
