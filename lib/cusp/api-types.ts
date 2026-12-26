/**
 * Response shapes of the CUSP gateway's public HTTP API (docs/spec.md section 10), as `api/src/index.ts` serves them.
 * Money is micro-USDC in decimal strings where the API sends strings; prices are USDC per 1M tokens as decimal strings.
 *
 * Fields marked "not served yet" are in the spec but not in the gateway today. The app reads them from sample data
 * and labels them so (lib/cusp/api.ts).
 */
import type { SpeedLabel } from "@cusp/sdk/community";
import type { Countersignature, SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

export type { Countersignature, ReceiptV1, SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

/** Verification tiers (docs/spec.md section 6). */
export type Tier = "signed" | "metered" | "audited" | "re-executed" | "upstream-attested";

export type ProviderStatus = "registered" | "probation" | "active" | "suspended" | "unregistered" | "exiting";

export interface Supports {
  tools: boolean;
  json: boolean;
  reasoning: boolean;
  logprobs?: boolean;
}

export interface ModelManifest {
  root: string;
  repo: string;
  commit: string;
  file: string | null;
  quantization: string;
  base: string | null;
}

/** `GET /v1/models` item. */
export interface ApiModel {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  name: string;
  description: string;
  context_length: number;
  cusp: {
    /** Set on `cusp/auto`: the gateway picks a model per request, billed at that model's price. */
    auto?: boolean;
    licence: string;
    /** Null on `cusp/auto`. */
    hf_repo: string | null;
    manifests: ModelManifest[];
    endpoints: number;
    /** Lowest shown price across live endpoints, USDC per 1M tokens; null with no live endpoint. */
    pricing: { prompt: string | null; completion: string | null; unit: string };
    /** Measured medians of the live endpoint that answers fastest; null before one is measured, absent on an older gateway. */
    speed?: { ttft_p50_ms: number | null; tps_p50: number; label?: SpeedLabel; source?: "measured" | "live" } | null;
    tiers: Tier[];
    supports: Supports;
    /** A model a provider publishes from its own machine (docs/spec.md section 10); the fields below come with it. */
    community?: boolean;
    creator?: { handle: string; provider: string; name: string };
    /** sha256 of the weights file as the provider states it; receipts carry it as their manifest root. */
    fingerprint?: string;
    base?: string | null;
    architecture?: string | null;
    format?: string;
    file?: string | null;
    size_bytes?: number | null;
    quantization?: string;
    /** What the provider's node measured when it published the model. */
    measured?: { tps: number; ttft_ms: number | null; memory_mib: number | null; at: number } | null;
    published_at?: number;
  };
}

export interface EndpointPricing {
  /** Shown prices: provider price plus CUSP fee, model developer share and any royalty. */
  prompt: string;
  completion: string;
  cached: string;
  /** The provider's own posted price. */
  provider_prompt: string;
  provider_completion: string;
  unit: string;
}

/** `GET /v1/models/{author}/{slug}/endpoints` row. */
export interface ApiEndpoint {
  provider: string;
  node: string;
  name: string;
  operator: "cusp" | "independent" | string;
  model: string;
  manifest_root: string;
  quantization: string;
  context_length: number;
  max_output: number;
  supports: Supports;
  status: ProviderStatus | string;
  routable: boolean;
  reason: string | null;
  tier: Tier;
  score_bps: number;
  pricing: EndpointPricing | null;
  ttft_p50_ms: number | null;
  tps_p50: number | null;
  capacity: number;
  engine: string | null;
  gpu_class: string | null;
  connected: boolean;
  last_seen: number;
  /** A model of the provider's own (see ApiModel). */
  community?: boolean;
  /** Not served yet: share of the last 7 days the endpoint was connected and answering, 0..1. */
  uptime_7d?: number | null;
  /** Not served yet: p90 time to first token over canaries, ms. */
  ttft_p90_ms?: number | null;
  /** Not served yet: how much traffic the tier rests on, e.g. "212 canaries in 7 days". */
  tier_coverage?: string | null;
  /** Not served yet: when the tier was last refreshed, unix ms. */
  tier_checked_at?: number | null;
}

export interface ApiEndpoints {
  model: string;
  data: ApiEndpoint[];
}

/** `GET /v1/providers` item. */
export interface ApiProviderSummary {
  provider: string;
  name: string;
  operator: string;
  status: ProviderStatus | string;
  /** On-chain status; null for a provider that is not registered on the program. */
  chain_status?: string | null;
  /** It serves nothing but models published under its own name, which have no admission. */
  community_only?: boolean;
  nodes: number;
  models: string[];
  connected: boolean;
  score_bps: number;
}

export interface ScorePoint {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  model: string;
  score_bps: number;
  r_bps: number;
  v_bps: number;
  l_bps: number;
  t_bps: number;
  n: number;
}

export interface Incident {
  id: string;
  at: number;
  kind: "deterministic-fault" | "statistical" | "outage" | "suspension" | "note";
  title: string;
  detail: string;
  resolved_at: number | null;
  /** Hash of the evidence the verifier posted, when there is one. */
  evidence: string | null;
}

/** `GET /v1/providers/{authority}`. */
export interface ApiProviderDetail {
  provider: string;
  name: string;
  operator: string;
  status: ProviderStatus | string;
  /** On-chain status; `status` says "probation" for both registered and probation, which are routed alike. */
  chain_status?: string | null;
  endpoints: ApiEndpoint[];
  last_24h: { requests: number | null; ok: number | null; earned_micro: number | null; completion_tokens: number | null } | null;
  /** Not served yet: on-chain stake in micro-USDC. */
  stake_micro?: string | null;
  /** Not served yet: daily score points over the 14-day window. */
  score_history?: ScorePoint[];
  /** Not served yet: public incident notes. */
  incidents?: Incident[];
  /** Not served yet: when the provider registered, unix ms. */
  registered_at?: number | null;
}

/** The `cusp` object on a completion's final usage chunk (docs/spec.md section 4). */
export interface CuspMeta {
  requestId: string;
  provider: string;
  model: string;
  manifestRoot: string;
  tier: Tier;
  costMicro: string;
  receipt: SignedReceiptV1;
  countersignature: Countersignature | null;
  /** The model id asked for; `model` and the receipt name the one that answered. */
  requested_model?: string;
  /** Why another model answered; null when the one asked for did, or for `cusp/auto`. */
  fallback_reason?: string | null;
}

/** The hourly receipts anchor for one request, as GET /v1/generation sends it. The gateway sends no leaf (the browser
 * derives it from the receipt hash) and no posting time; the uri and leaves_hash name the published leaf file. */
export interface AnchorProof {
  kind: "receipts";
  epoch: number;
  root: string;
  proof: string[];
  signature: string | null;
  uri?: string | null;
  leaves_hash?: string | null;
  /** Sent by older gateways and the fixtures; when present it must equal the derived leaf. */
  leaf?: string;
  posted_at?: number;
}

export interface AuditResult {
  kind: "recount" | "canary" | "re-execution";
  ok: boolean;
  detail: string;
  at: number;
}

/** `GET /v1/generation?id=`. */
export interface ApiGeneration {
  id: string;
  model: string;
  provider: string | null;
  status: string;
  tier: Tier | null;
  cost_micro: string;
  usage: { prompt_tokens: number | null; completion_tokens: number | null; cached_tokens: number | null };
  ttft_ms: number | null;
  latency_ms: number | null;
  receipt: SignedReceiptV1 | null;
  countersignature: Countersignature | null;
  anchor: AnchorProof | null;
  audit: AuditResult | null;
  created_at: number;
}

/** A figure's window: the last 24 hours with enough requests, else 7 days, else all time. */
export type SpeedWindow = "24h" | "7d" | "all";
/** The speed figures of `/v1/network/stats` and `/v1/status`, each with its request count and window. */
export interface ApiFirstToken {
  network: { p50_ms: number | null; n: number; window: SpeedWindow };
  fastest_route: { model: string; provider: string; name: string; p50_ms: number; n: number; window: SpeedWindow } | null;
  /** From a request reaching the gateway to the first token it relayed: the gateway's own time is in it (newer gateways). */
  end_to_end?: { p50_ms: number | null; n: number; window: SpeedWindow };
}

/** `GET /v1/network/stats`. */
export interface ApiNetworkStats {
  last_24h: {
    requests: number | null;
    ok: number | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    billed_micro: number | null;
    accounts: number | null;
    /** Prompt plus completion tokens of answered requests (newer gateways). */
    tokens_served?: number | null;
  };
  /** Since the first request the gateway recorded. `tokens_served` is prompt plus completion tokens of answered requests. */
  all_time?: {
    requests: number | null;
    ok: number | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    tokens_served: number | null;
    since: number | null;
  };
  /** Online: connected and seen in the last 12 minutes, as /v1/providers and endpoints mark `connected`. */
  live: { providers: number | null; nodes: number | null; endpoints: number | null; models?: number | null };
  providers?: { registered_on_chain: number | null; house: number };
  models_listed?: number;
  /** Median time to first token over the whole network, from people's own requests: CUSP's checks are left out. */
  ttft?: ApiFirstToken["network"];
  /** The provider and model serving now with the lowest median (newer gateways). */
  fastest_route?: ApiFirstToken["fastest_route"];
  end_to_end?: ApiFirstToken["end_to_end"];
  house_providers: number;
}

/** `GET /v1/status`. */
export interface ApiStatus {
  status: "operational" | "degraded" | "down";
  components: Record<string, string>;
  models: { model: string; endpoints: number }[];
  /** `ttft_ms` is the hour's average; `ttft_p50_ms` the median of answered requests (newer gateways). */
  last_hour: { n: number | null; ok: number | null; ttft_ms: number | null; ttft_p50_ms?: number | null } | null;
  first_token?: ApiFirstToken;
  checked_in_ms: number;
  /** Not served yet. */
  incidents?: Incident[];
  /** Not served yet: unix ms of the last receipts anchor. */
  last_anchor_at?: number | null;
  /** Not served yet: seconds the settler is behind. */
  settler_lag_s?: number | null;
}

/** Leg-1 channel state (docs/spec.md section 7), as api/src/payments serves it. */
export interface ChannelState {
  address: string;
  kind: "operator" | "session";
  status: "open" | "closing" | "closed";
  depositMicro: string;
  spentMicro: string;
  settledMicro: string;
  /** The highest signed cumulative voucher. */
  voucherMicro: string;
  availableMicro: string;
}

export interface ApiBalance {
  account: string;
  /** Starter and granted credits still available (after spend and live holds). */
  creditsMicro: string;
  heldMicro: string;
  spentMicro: string;
  starterGranted: boolean;
  channel?: ChannelState | null;
}

/** `GET /v1/account`. */
export interface ApiAccount {
  account: string;
  balance: ApiBalance;
  mode: "credits" | "operator" | "session" | string;
  cluster: string;
  /** Not served yet: per-account limits. */
  limits?: { daily_spend_micro: string; rpm: number } | null;
}

/** `GET /v1/account/usage` row. */
export interface ApiUsageRow {
  id: string;
  provider: string | null;
  model: string;
  status: string;
  billed_micro: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  cached_tokens: number | null;
  ttft_ms: number | null;
  latency_ms: number | null;
  tier: Tier | null;
  receipt_hash: string | null;
  error: string | null;
  created_at: number;
}

/** `GET /v1/keys` row. */
export interface ApiKeyRow extends Partial<KeyRules>, Partial<AgentRules> {
  prefix: string;
  name: string;
  created_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
  /** Active keys only. `left` counts requests still running; null without that cap. */
  spent_today_micro?: string;
  spent_total_micro?: string;
  daily_left_micro?: string | null;
  total_left_micro?: string | null;
  /** The owner paused it (docs/agent-wallets.md). */
  paused?: boolean;
  paused_at?: number | null;
  /** Requests refused by its rules since 00:00 UTC. */
  refusals_today?: number;
  /** Its registration on the Solana Agent Registry; null until its owner registers it. */
  onchain?: ApiAgentOnchain | null;
  /** What it may still spend without asking its owner, while that lasts; null when none is running. */
  allowance?: { amount_micro: string; used_micro: string; left_micro: string; created_at: number; expires_at: number } | null;
}

/** An agent's registration and on-chain budget, as the gateway last read them. */
export interface ApiAgentOnchain {
  /** The agent's own public key, which is its address in the registry. */
  agent: string;
  registry_account: string;
  registered_at: number | null;
  register_tx: string | null;
  /** The hash of the rules as they are now, and the one the owner signed on chain. */
  policy_hash: string;
  onchain_policy_hash: string | null;
  state: "active" | "policy_hash_mismatch" | "revoked";
  read_at: number | null;
  page: string;
  /** The payment channel that holds its total budget. */
  channel: { address: string; status: string; mint: string | null; deposit_micro: string; spent_micro: string; left_micro: string } | null;
}

/** An unsigned transaction for the owner's wallet, base64. */
export interface ApiAgentTx {
  transaction: string;
  signers: string[];
  lastValidBlockHeight?: number;
  policy_hash?: string;
  /** From `fund`: the channel it opens or adds to. */
  channel?: string;
}

/** `GET /v1/agents/{agent}`: a registered agent's public record. */
export interface ApiAgentRecord {
  agent: string;
  name: string;
  owner: string;
  role: string;
  created_at: number;
  revoked: boolean;
  rules: KeyRules & AgentRules;
  registry: ApiAgentOnchain & { program: string; cluster: string };
  spend: { today_micro: string; total_micro: string; receipts: number; receipts_micro: string };
  receipts: { id: string; created_at: number; model: string; billed_micro: string; tier: string | null; receipt_hash: string }[];
}

/** `GET /v1/agents/{agent}/outcomes`: what CUSP's attestor wrote about it in the registry. */
export interface ApiAgentOutcomes {
  attestors: string[];
  count: number;
  revoked: number;
  outcomes: { kind: string; value: string; decimals: number; score: number | null; uri: string; hash: string | null; slot: string; signature: string }[];
  others: { count: number; clients: number };
  partial: boolean;
  read_at: number;
}

/** The agent wallet rules beyond the caps, models and price (docs/agent-wallets.md); null means no rule. */
export interface AgentRules {
  /** The most one request may cost, micro-USDC. */
  request_cap_micro: string | null;
  /** Above this a request waits for the owner's approval, micro-USDC. */
  approval_above_micro: string | null;
  rate_limit_per_min: number | null;
  /** Unix ms after which the key is refused. */
  expires_at: number | null;
  min_tier: "signed" | "metered" | "audited" | "re-executed" | null;
  /** Provider names or ids. */
  allowed_providers: string[] | null;
}

/** `GET /v1/keys`: the keys and the account's kill switch. */
export interface ApiAgents {
  keys: ApiKeyRow[];
  stoppedAt: number | null;
}

/** `GET /v1/keys/{prefix}/activity`: one agent's spend log, newest first. */
export interface ApiAgentActivity {
  key: ApiKeyRow;
  requests: { id: string; created_at: number; model: string; provider: string | null; status: string; billed_micro: string; prompt_tokens: number | null; completion_tokens: number | null; tier: string | null; receipt_hash: string | null; error: string | null }[];
  refusals: { id: string; created_at: number; code: string; rule: string | null; model: string | null; needed_micro: string | null; message: string }[];
  approvals: ApiApproval[];
}

/** An agent's request above its approval threshold. */
export interface ApiApproval {
  id: string;
  key_prefix?: string | null;
  key_name?: string | null;
  created_at: number;
  status: "pending" | "approved" | "denied" | "used" | "expired";
  /** Why it is in that state, for example `not_approved_in_time`. */
  reason?: string | null;
  model: string;
  needed_micro: string;
  decided_at: number | null;
  used_at: number | null;
  expires_at: number;
}

/** A key's spending rules, as `POST` and `PATCH /v1/keys` take them; null means no rule. */
export interface KeyRules {
  daily_cap_micro: string | null;
  total_cap_micro: string | null;
  allowed_models: string[] | null;
  /** USDC per 1M tokens, fees included. */
  max_price: { prompt: number | null; completion: number | null } | null;
  /** Answers when the model asked for is offline or over the price limit. */
  backup_model: string | null;
}

/** `POST /v1/keys`. */
export interface ApiNewKey extends Partial<KeyRules>, Partial<AgentRules> {
  key: string;
  prefix: string;
  name: string;
  note: string;
}

/** `POST /v1/auth/challenge`. */
export interface ApiChallenge {
  message: string;
  token: string;
  expiresAt: number;
}

/** `POST /v1/auth/verify` and `POST /v1/auth/privy`. */
export interface ApiSignin {
  account: string;
  session: string;
  expiresAt: number;
  balance: ApiBalance;
  /** Whether this sign-in created the account with starter credits, found an existing one, or hit the daily limit. */
  starter?: "granted" | "existing" | "limited";
}

/** `GET /v1/credits/deposit`: the vault and the coins a top-up may use. */
export interface ApiDepositInfo {
  address: string;
  cluster: string;
  mints: { mint: string; name: string; decimals: number; tokenAccount: string }[];
  minMicro: string;
  maxMicro: string;
}

/** `POST /v1/credits/deposit`. */
export interface ApiDeposit {
  account: string;
  signature: string;
  mint: string;
  mintName: string;
  creditedMicro: string;
  balance: ApiBalance;
  explorer: string;
  duplicate: boolean;
}

/** `GET /v1/account/deposits` row. */
export interface ApiDepositRow {
  kind: "deposit";
  signature: string;
  mint: string;
  mint_name: string;
  amount_micro: string;
  slot: number | null;
  block_time: number | null;
  created_at: number;
  credited: boolean;
  explorer: string;
}

/** `POST /v1/credits/faucet`. */
export interface ApiFaucet {
  account: string;
  grantedMicro: string;
  balance: ApiBalance;
  nextClaimAt: number;
}

/* ---------- provider console, developer console, network (not served yet) ---------- */

/** One check in a verifier admission report (verifier/src/api/contract.ts `Check`). */
export interface AdmissionCheck {
  name: string;
  ok: boolean;
  detail?: string;
  /** The operator's next step when the check failed (verifier/src/operator.ts). */
  fix?: string;
}

/**
 * `GET /v1/node/admission?provider=` item: the verifier's latest admission or canary report per model and manifest
 * (docs/spec.md section 10; the report shape is verifier/src/api/contract.ts).
 */
export interface ApiAdmission {
  kind?: "admission";
  id?: string;
  at: number;
  provider: string;
  signer: string | null;
  model: string;
  manifestRoot: string;
  passed: boolean;
  checks: AdmissionCheck[];
}

export interface VoucherRow {
  channel: string;
  cumulativeMicro: string;
  settledMicro: string;
  /** Unix ms, when the gateway reports it. */
  issued_at: number | null;
}

export interface EarningsDay {
  day: string;
  requests: number;
  earned_micro: string;
}

export interface ApiEarnings {
  today_micro: string;
  week_micro: string;
  /** Credited but not yet settled to the provider's wallet. */
  unsettled_micro: string;
  /** Held back over the last 7 days for responses whose receipts failed checks, or usage the recount disallowed. */
  withheld_micro: string;
  days: EarningsDay[];
  /** The latest leg-2 voucher per channel. */
  vouchers: VoucherRow[];
}

/** A node the provider runs, as the gateway sees its connection. */
export interface NodeRow {
  node: string;
  version: string | null;
  connected: boolean;
  last_seen: number;
  engine: string | null;
  gpu_class: string | null;
  models: string[];
  in_flight: number;
  capacity: number;
  /** "serving" | "loading" | "draining" | "offline" */
  phase: string;
  /** Per model: whether requests are routed to it, and why not. */
  routes?: { model: string; routable: boolean; reason: string | null }[];
}

export interface ActivityHour {
  hour: number;
  requests: number;
  ok: number;
  errors: number;
  earned_micro: string;
}

export interface ErrorRow {
  at: number;
  node: string;
  model: string;
  /** Feed status: error, timeout, empty, receipt_fault, rate_limited. */
  code: string;
  message: string;
  request_id: string | null;
}

/** `GET /v1/providers/{authority}/activity`: the provider dashboard. */
export interface ApiProviderActivity {
  provider: string;
  nodes: NodeRow[];
  /** The last 24 hours, oldest first. */
  hours: ActivityHour[];
  errors: ErrorRow[];
  earnings: ApiEarnings;
}

/** `GET /v1/providers/{authority}/live`: polled every few seconds; `rev` changes when the provider's pages would. */
export interface ApiProviderLive {
  provider: string;
  at: number;
  rev: string;
  registered: boolean;
  status: string | null;
  chain_status?: string | null;
  nodes: NodeRow[];
  last_request_at: number | null;
  admission_at: number | null;
  earnings: { earned_micro: string; unvouchered_micro: string; unsettled_micro: string; settled_micro: string; voucher_micro: string | null; channel: string | null };
}

export type ClaimState = "unclaimed" | "pending" | "challenged" | "claimed";

export interface DevVault {
  model: string;
  manifest_root: string;
  hf_repo: string;
  claim: ClaimState;
  payout: string | null;
  royalty_bps: number;
  accrued_micro: string;
  withdrawn_micro: string;
  challenge_until: number | null;
  independent_buyers: number;
}

export interface AnchorRow {
  kind: "receipts" | "usage" | "score";
  epoch: number;
  root: string;
  count: number;
  posted_at: number;
  signature: string;
}

export interface SettlementRow {
  signature: string;
  at: number;
  leg: 1 | 2;
  channels: number;
  amount_micro: string;
}

export interface ApiNetworkLedger {
  anchors: AnchorRow[];
  settlements: SettlementRow[];
  open_channels: { leg1: number; leg2: number };
  totals: { settled_micro: string; dev_vaults_micro: string; fees_micro: string };
}

/** One node of `GET /v1/providers/{provider}/onboarding`. */
export interface OnboardingNode {
  /** The node's receipt key. */
  signer: string;
  connected: boolean;
  last_seen: number;
  version: string | null;
  /** The node can sign its own registration when the dashboard asks. */
  cosign: boolean;
  registered: boolean;
  models: { id: string; manifest_root: string; accepted: boolean; /** Published under the provider's own name; absent on an older gateway. */ community?: boolean; quantization: string; context_length: number; max_output: number; supports: Supports; routable: boolean; reason: string | null; phase: string }[];
}

/** `GET /v1/providers/{provider}/onboarding`: what the dashboard's next steps are computed from. */
export interface ApiOnboarding {
  provider: string;
  house: boolean;
  chain: { status: string; name: string; stake_micro: string; stake_mint: string | null; signers: string[]; offers: Record<string, { priceIn: string; priceOut: string; priceCached: string; version: number; manifestRoot: string }> } | null;
  nodes: OnboardingNode[];
  /** What the gateway sends a new provider's wallet, when it does. */
  fund: { usdc_micro: string; lamports: string; mint: string; mint_name: string } | null;
}

/** One referral as `GET /v1/providers/{provider}/referrals` shows it: the other provider and where the referral stands. */
export interface ApiReferral {
  /** The invited provider (in `invites`) or the inviter (in `invited_by`). */
  provider: string;
  name: string | null;
  /** When the invite was accepted, unix ms. */
  joined_at: number;
  /** not_registered: accepted but not on chain yet; waiting: on the way; counted: met the bar; not_counted: never will. */
  state: "not_registered" | "waiting" | "counted" | "not_counted";
  /** Why a referral does not count, in plain words. */
  reason: string | null;
  counted_at: number | null;
  progress: { chain_status: string | null; probation_passed: boolean; correct_requests: number; needed: number; recent_fault: boolean };
  /** What it has served and paid so far. Missing on a gateway from before referrals paid. */
  rewards?: ApiReferralRewards;
}

/** `GET /v1/referrals/program`: what referrals pay (api/src/referrals/config.ts). */
export interface ApiReferralProgram {
  cluster: string;
  correct_requests: number;
  threshold_tokens: number;
  share_bps: number;
  share_days: number;
  rebate_bps: number;
  rebate_days: number;
  /** CUSP's own fee, which both are paid from. */
  fee_bps: number;
  cap_micro: string;
  cap_days: number;
  min_payout_micro: string;
  review_days: number;
  flag_lookback_days: number;
}

export interface ApiReferralRewards {
  /** Checked tokens served to independent buyers, against what starts the referrer's share. */
  tokens: number;
  threshold: number;
  tokens_left_out: number;
  started_at: number | null;
  ends_at: number | null;
  stopped_at: number | null;
  stop_reason: string | null;
  /** The referrer's share. */
  earned_micro: string;
  paid_micro: string;
  /** The invited provider's own part of CUSP's fee, for its first days after probation. */
  rebate: { from: number | null; until: number | null; earned_micro: string; paid_micro: string };
  /** The record on the referrer's Solana Agent Registry entry. */
  record: { asset: string; signature: string; at: number } | null;
}

export interface ApiReferralPayout {
  /** UTC day number: work served before that day began. */
  day: number;
  amount_micro: string;
  /** Null until the transfer is confirmed. */
  signature: string | null;
  paid_at: number | null;
  lines: { provider: string; role: "referrer" | "invited"; tokens: number; basis_micro: string; amount_micro: string }[];
}

/** One row of `GET /v1/referrals/leaderboard`. */
export interface ApiRecruiter {
  rank: number;
  provider: string;
  name: string | null;
  joined: number;
  counted: number;
  tokens: number;
  paid_micro: string;
}

/** One row of `GET /v1/referrals/queue`. */
export interface ApiQueuedOperator {
  place: number;
  provider: string;
  name: string;
  status: string;
  stake_micro: string;
  score_bps: number | null;
  models: string[];
  counted: number;
  priority: boolean;
}

/** `GET /v1/providers/{provider}/referrals`. */
export interface ApiReferrals {
  provider: string;
  /** Its invite code, once it made one. */
  code: string | null;
  /** Correct requests from real buyers before a referral counts. */
  needed: number;
  invited_by: ApiReferral | null;
  invites: ApiReferral[];
  /** opened: networks that opened the invite link; joined: invited providers registered on chain; counted: met the bar. */
  totals: { opened: number; joined: number; counted: number };
  /** The rest is missing on a gateway from before referrals paid. */
  program?: ApiReferralProgram;
  recruiter?: { rank: number; of: number; counted: number; tokens: number; priority: boolean } | null;
  earned_micro?: string;
  paid_micro?: string;
  payouts?: ApiReferralPayout[];
  /** Its own Solana Agent Registry entry, once linked. */
  agent?: string | null;
}
