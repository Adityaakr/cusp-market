/**
 * `CuspApi`: a typed client for the CUSP gateway's public HTTP API (docs/spec.md section 10). It uses only `fetch`,
 * so it runs in browsers, Node 18+ and Workers, and pulls in no Solana library.
 *
 *   const cusp = new CuspApi({ apiKey: process.env.CUSP_API_KEY });   // baseUrl defaults to CUSP_API_URL
 *   const { completion, check } = await cusp.chat({ model: "qwen/qwen3-8b", messages: [{ role: "user", content: "hi" }] });
 *   console.log(completion.choices[0].message.content, check.ok);
 *
 * Every chat answer is checked before it is returned: the provider's receipt against the request sent and the answer
 * received, and the gateway's countersignature over the cost (`checkCuspMeta`). The check result comes back with the
 * answer; `strict: true` makes a failed check throw instead.
 */
import { assembledFromCompletion, ChatAssembler, type ChunkUsage } from "./assemble";
import { checkCuspMeta, cuspOf, type BuyerRequest, type CuspMeta } from "./response";
import type { SpeedLabel } from "./community";
import type { AssembledResponse, CheckResult } from "./receipt-v1";

/** The public devnet gateway (test tokens only). */
export const CUSP_API_URL = "https://api.cusp.fi";
/** The gateway `npm run dev:stack` starts in `api/`. */
export const DEV_STACK_URL = "http://127.0.0.1:8787";

/* ---------------------------------------------------------------- request and response shapes */

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool" | "developer" | (string & {});
  content: string | null | unknown[];
  name?: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
}

/** OpenRouter-style provider preferences (section 10). */
export interface ProviderPreferences {
  order?: string[];
  only?: string[];
  ignore?: string[];
  /** False: one provider, and no model the request does not name. */
  allow_fallbacks?: boolean;
  sort?: "price" | "throughput" | "latency";
  /** USDC per 1M tokens. */
  max_price?: { prompt?: number | string; completion?: number | string };
  quantizations?: string[];
  require_parameters?: boolean;
  /** Lowest verification tier accepted (section 6). */
  min_tier?: "signed" | "metered" | "audited" | "re-executed" | "upstream-attested";
}

export interface ChatRequest extends BuyerRequest {
  messages: ChatMessage[];
  stream?: boolean;
  provider?: ProviderPreferences;
  /** OpenRouter compatibility: `"fallback"` is what the gateway does by default. */
  route?: "fallback";
  [extra: string]: unknown;
}

export interface ChatCompletion {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: { index: number; message: { role: "assistant"; content: string | null; reasoning_content?: string; tool_calls?: unknown[] }; finish_reason: string | null }[];
  usage?: ChunkUsage;
  cusp?: CuspMeta;
}

export interface ChatChunk {
  id?: string;
  object?: "chat.completion.chunk";
  created?: number;
  model?: string;
  choices?: { index: number; delta: Record<string, unknown>; finish_reason: string | null }[];
  usage?: ChunkUsage | null;
  cusp?: CuspMeta;
  error?: { message: string; type?: string; code?: string };
}

/** Response headers the gateway sets on chat answers. */
export interface CuspHeaders {
  requestId: string | null;
  provider: string | null;
  model: string | null;
  manifestRoot: string | null;
  tier: string | null;
  costMicro: string | null;
  /** The model asked for, and why another answered (null when none did). */
  requestedModel: string | null;
  fallbackReason: string | null;
  /** Where the answer's receipt, countersignature and later its anchor proof are kept. */
  receiptUrl: string | null;
  /** What the paying credits or channel have left after this answer (micro-USDC; a stream counts its hold as spent). */
  fundsLeftMicro: string | null;
  /** The least of the funds left and each of the key's caps: what this key may still spend. */
  budgetLeftMicro: string | null;
  /** Under the key's own caps, when its owner set them. */
  keyDailyLeftMicro: string | null;
  keyTotalLeftMicro: string | null;
}

export interface ChatResult {
  completion: ChatCompletion;
  cusp: CuspMeta | null;
  check: CheckResult;
  headers: CuspHeaders;
}

export interface StreamResult {
  /** The answer reassembled from the chunks, in the non-streaming shape. */
  completion: ChatCompletion;
  chunks: ChatChunk[];
  cusp: CuspMeta | null;
  check: CheckResult;
  headers: CuspHeaders;
}

/** A model in `GET /v1/models`. */
export interface Model {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  name?: string;
  description?: string;
  context_length?: number;
  cusp: {
    /** Set on `cusp/auto`, which picks a model per request and is billed at that model's price. */
    auto?: boolean;
    licence: string;
    /** Null on `cusp/auto`. */
    hf_repo: string | null;
    manifests: { root: string; repo: string; commit: string; file: string | null; quantization: string; base: string | null }[];
    endpoints: number;
    /** Cheapest live price including fees, USDC per 1M tokens as a decimal string; null with no live endpoint. */
    pricing: { prompt: string | null; completion: string | null; unit: string };
    tiers: string[];
    supports: { tools: boolean; json: boolean; reasoning: boolean };
    /** Set on a model a provider publishes from its own machine; the fields below come with it. Ask for it by its full id. */
    community?: boolean;
    creator?: { handle: string; provider: string; name: string };
    /** sha256 of the weights file as the provider states it; receipts carry it as `manifestRoot`. */
    fingerprint?: string;
    base?: string | null;
    architecture?: string | null;
    format?: string;
    file?: string | null;
    size_bytes?: number | null;
    quantization?: string;
    /** Of the fastest live endpoint. A community model adds `label` and `source`: `measured` by its node, or `live` from paid requests. */
    speed?: { ttft_p50_ms: number | null; tps_p50: number; label?: SpeedLabel; source?: "measured" | "live" } | null;
    measured?: { tps: number; ttft_ms: number | null; memory_mib: number | null; at: number } | null;
    published_at?: number;
  };
}

/** One provider endpoint for a model (`GET /v1/models/{author}/{slug}/endpoints`). */
export interface Endpoint {
  provider: string;
  /** The node's receipt key. */
  node: string;
  name: string;
  operator: "cusp" | "independent" | string;
  model: string;
  manifest_root: string;
  quantization: string;
  context_length: number;
  max_output: number;
  supports: { tools: boolean; json: boolean; reasoning: boolean; logprobs?: boolean };
  status: string;
  routable: boolean;
  reason: string | null;
  tier: string;
  score_bps: number;
  /** Decimal strings, USDC per 1M tokens. `prompt`/`completion` include fees; `provider_*` are the provider's own price. */
  pricing: { prompt: string; completion: string; cached: string; provider_prompt: string; provider_completion: string; unit: string } | null;
  ttft_p50_ms: number | null;
  tps_p50: number | null;
  capacity: number;
  engine: string | null;
  gpu_class: string | null;
  connected: boolean;
  last_seen: number;
}

export interface ProviderSummary {
  provider: string;
  name: string;
  operator: string;
  status: string;
  nodes: number;
  models: string[];
  connected: boolean;
  score_bps: number;
}

export interface ProviderDetail {
  provider: string;
  name: string;
  operator: string;
  status: string;
  endpoints: Endpoint[];
  last_24h: { requests: number; ok: number | null; earned_micro: number | null; completion_tokens: number | null } | null;
}

/** `GET /v1/generation?id=`: the receipt, countersignature and, once posted, the anchor proof and audit. */
export interface Generation {
  id: string;
  model: string;
  provider: string;
  status: string;
  tier: string;
  cost_micro: string;
  usage: { prompt_tokens: number; completion_tokens: number; cached_tokens: number };
  ttft_ms: number | null;
  latency_ms: number | null;
  receipt: CuspMeta["receipt"];
  countersignature: CuspMeta["countersignature"];
  anchor: unknown | null;
  audit: unknown | null;
  created_at: number;
}

export interface SigninChallenge {
  message: string;
  token: string;
  expiresAt: number;
}

export interface Balance {
  account: string;
  creditsMicro: string;
  heldMicro: string;
  spentMicro: string;
  starterGranted: boolean;
}

export interface SigninResult {
  account: string;
  session: string;
  expiresAt: number;
  balance: Balance;
  /** Starter credits on this sign-in: granted to the first few new wallets per network per day, else limited. */
  starter?: "granted" | "existing" | "limited";
}

/** `POST /v1/credits/faucet`: credits granted once a day to a signed-in wallet holding less than the threshold. */
export interface FaucetResult {
  account: string;
  grantedMicro: string;
  balance: Balance;
  nextClaimAt: number;
}

export interface ApiKeyRow {
  prefix: string;
  name: string;
  created_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
}

export interface NewApiKey {
  /** The secret. Shown once. */
  key: string;
  prefix: string;
  name: string;
}

/**
 * An agent key's policy, as `POST /v1/keys` and `PATCH /v1/keys/{prefix}` take it (docs/agent-wallets.md). Micro-USDC
 * as strings of digits; prices in USD per 1M tokens, fees included. null clears a rule.
 */
export interface KeyRules {
  request_cap_micro?: string | null;
  daily_cap_micro?: string | null;
  total_cap_micro?: string | null;
  allowed_models?: string[] | null;
  backup_model?: string | null;
  allowed_providers?: string[] | null;
  min_tier?: "signed" | "metered" | "audited" | "re-executed" | null;
  max_price?: { prompt?: number | null; completion?: number | null } | null;
  rate_limit_per_min?: number | null;
  /** Unix ms. */
  expires_at?: number | null;
  approval_above_micro?: string | null;
}

/** `GET /v1/approvals/{id}`: an approval an agent asked for when a request was above its owner's threshold. */
export interface Approval {
  id: string;
  status: "pending" | "approved" | "denied" | "used" | "expired" | string;
  /** Why: `not_approved_in_time`, `not_used_in_time`, `denied_by_owner`, `ask_above_raised` or `allowance` (both go through now); null when the status says it all. */
  reason?: string | null;
  [extra: string]: unknown;
}

export interface Account {
  account: string;
  balance: Balance;
  mode: "credits" | "operator" | "session" | string;
  cluster: string;
  /** With an API key: its spending rules, what it spent and what is left under each cap (null without that cap). */
  key?: {
    prefix: string;
    name: string;
    daily_cap_micro: string | null;
    total_cap_micro: string | null;
    allowed_models: string[] | null;
    max_price: { prompt?: number; completion?: number } | null;
    backup_model: string | null;
    request_cap_micro?: string | null;
    allowed_providers?: string[] | null;
    min_tier?: string | null;
    rate_limit_per_min?: number | null;
    expires_at?: number | null;
    approval_above_micro?: string | null;
    paused?: boolean;
    spent_today_micro: string;
    spent_total_micro: string;
    daily_left_micro: string | null;
    total_left_micro: string | null;
    /** What it may still spend above approval_above_micro without asking, until expires_at (unix ms); null when none is running. */
    allowance?: { amount_micro: string; used_micro: string; left_micro: string; created_at: number; expires_at: number } | null;
  };
  [extra: string]: unknown;
}

export interface UsageRow {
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
  tier: string | null;
  receipt_hash: string | null;
  error: string | null;
  created_at: number;
}

export interface NetworkStats {
  last_24h: Record<string, number | null>;
  live: { providers: number; nodes: number; endpoints: number } | Record<string, number | null>;
  house_providers: number;
  [extra: string]: unknown;
}

export interface Status {
  status: "operational" | "degraded" | "down" | string;
  components: Record<string, string>;
  models: { model: string; endpoints: number }[];
  last_hour?: Record<string, number | null>;
  [extra: string]: unknown;
}

/** An unsigned transaction for the wallet to sign (channel open, top-up, close). */
export interface UnsignedTransaction {
  /** Base64 of the serialized legacy transaction, signature slots empty: pass it to the wallet's `signTransaction`. */
  transaction: string;
  /** Who must sign: the wallet, which is also the fee payer. */
  signers?: string[];
  lastValidBlockHeight?: number;
  [extra: string]: unknown;
}

/** `POST /v1/account/channel/open` without `channel`: the `open` to sign, and the channel it creates. */
export interface ChannelOpenTx extends UnsignedTransaction {
  channel: string;
  /** operator: CUSP's key signs a voucher per request (deposit capped). session: the `signer` you gave signs. */
  mode: "operator" | "session";
  mint: string;
  depositMicro: string;
  signer: string;
  payee: string;
  gracePeriodSecs: number;
}

/** `POST /v1/account/channel/open { channel }`: the channel attached (operator mode) or admitted (session mode). */
export interface ChannelAttached {
  channel: string;
  mode: "operator" | "session";
  attached: boolean;
  depositMicro: string;
  settledMicro?: string;
  [extra: string]: unknown;
}

/** `POST /v1/account/channel/close`: closed by CUSP now, or a `request_close` for the wallet to sign. */
export interface ChannelClose {
  channel: string;
  closed: boolean;
  by: "cusp" | "wallet";
  transaction?: string;
  [extra: string]: unknown;
}

/* ---------------------------------------------------------------- errors */

/** A gateway error, in OpenAI's shape (`{ error: { message, type, code } }`). */
export class CuspApiError extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    readonly code: string,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "CuspApiError";
  }

  /** 402: the account cannot cover the request's worst case. */
  get insufficientBalance(): boolean {
    return this.status === 402;
  }
}

/** Thrown by `strict` calls when the answer's receipt does not check out. */
export class CuspCheckError extends Error {
  constructor(
    readonly check: CheckResult,
    readonly cusp: CuspMeta | null,
  ) {
    super(`CUSP receipt check failed: ${check.checks.filter((c) => !c.ok).map((c) => c.name).join(", ") || "no receipt"}`);
    this.name = "CuspCheckError";
  }
}

/* ---------------------------------------------------------------- client */

export interface RequestContext {
  method: string;
  /** Path only, e.g. `/v1/chat/completions`. */
  path: string;
  body: string;
}

export interface CuspApiOptions {
  /** Gateway origin (default `CUSP_API_URL`); a trailing `/v1` is accepted. */
  baseUrl?: string;
  /** API key (`cusp_sk_…`) or a wallet session token (`v1.…`). */
  apiKey?: string;
  /** Pin the gateway's countersigning key (base58): answers countersigned by any other key fail the check. */
  gatewayKey?: string;
  /** Throw `CuspCheckError` when an answer's receipt fails a check (default false: the check is returned). */
  strict?: boolean;
  fetch?: typeof fetch;
  /** Extra headers for every request. */
  headers?: Record<string, string>;
  /** Per-request headers computed from the exact body, e.g. session-mode payment headers (`CuspSession`). */
  sign?: (req: RequestContext) => Promise<Record<string, string>> | Record<string, string>;
}

const trimBase = (u: string) => u.replace(/\/+$/, "").replace(/\/v1$/, "");

function cuspHeaders(h: Headers): CuspHeaders {
  return {
    requestId: h.get("cusp-request-id"),
    provider: h.get("cusp-provider"),
    model: h.get("cusp-model"),
    manifestRoot: h.get("cusp-manifest-root"),
    tier: h.get("cusp-tier"),
    costMicro: h.get("cusp-cost-micro"),
    requestedModel: h.get("cusp-requested-model"),
    fallbackReason: h.get("cusp-fallback-reason"),
    receiptUrl: h.get("cusp-receipt-url"),
    fundsLeftMicro: h.get("cusp-funds-left-micro"),
    budgetLeftMicro: h.get("cusp-budget-left-micro"),
    keyDailyLeftMicro: h.get("cusp-key-daily-left-micro"),
    keyTotalLeftMicro: h.get("cusp-key-total-left-micro"),
  };
}

async function toError(res: Response): Promise<CuspApiError> {
  const text = await res.text().catch(() => "");
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  const e = (body as { error?: { message?: string; type?: string; code?: string } } | null)?.error;
  return new CuspApiError(res.status, e?.type ?? "http_error", e?.code ?? String(res.status), e?.message ?? (text || res.statusText), body);
}

/** Split an SSE byte stream into `data:` payloads. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let at: number;
    while ((at = buf.search(/\r?\n\r?\n/)) >= 0) {
      const event = buf.slice(0, at);
      buf = buf.slice(at).replace(/^\r?\n\r?\n/, "");
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) yield data;
    }
    if (done) break;
  }
  if (buf.trim().startsWith("data:")) yield buf.trim().slice(5).trim();
}

export class CuspApi {
  readonly baseUrl: string;
  private readonly opts: CuspApiOptions;
  private readonly f: typeof fetch;

  constructor(opts: CuspApiOptions = {}) {
    this.opts = opts;
    this.baseUrl = trimBase(opts.baseUrl ?? CUSP_API_URL);
    this.f = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  }

  /** OpenAI SDK options for this gateway: `new OpenAI(cusp.openaiOptions())`. */
  openaiOptions(): { baseURL: string; apiKey: string } {
    return { baseURL: `${this.baseUrl}/v1`, apiKey: this.opts.apiKey ?? "" };
  }

  /** A copy of this client with other options, e.g. `withOptions({ apiKey: session })`. */
  withOptions(more: Partial<CuspApiOptions>): CuspApi {
    return new CuspApi({ ...this.opts, ...more, baseUrl: more.baseUrl ?? this.baseUrl });
  }

  private async raw(method: string, path: string, body?: unknown, auth = true): Promise<Response> {
    const text = body === undefined ? "" : JSON.stringify(body);
    const headers: Record<string, string> = { ...this.opts.headers };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (auth && this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`;
    if (this.opts.sign) Object.assign(headers, await this.opts.sign({ method, path: path.split("?")[0]!, body: text }));
    const res = await this.f(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : text });
    if (!res.ok) throw await toError(res);
    return res;
  }

  private async json<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    return (await (await this.raw(method, path, body, auth)).json()) as T;
  }

  /* ---------- catalogue ---------- */

  async models(): Promise<Model[]> {
    return (await this.json<{ data: Model[] }>("GET", "/v1/models", undefined, false)).data;
  }

  async model(id: string): Promise<Model | null> {
    return (await this.models()).find((m) => m.id === id) ?? null;
  }

  /** Provider endpoints for a model. `all: true` includes offline and unroutable ones. */
  async endpoints(modelId: string, opts: { all?: boolean } = {}): Promise<Endpoint[]> {
    const [author, slug] = modelId.split("/");
    if (!author || !slug) throw new Error(`model id must be author/slug, got ${modelId}`);
    return (await this.json<{ data: Endpoint[] }>("GET", `/v1/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints${opts.all ? "?all=1" : ""}`, undefined, false)).data;
  }

  async providers(): Promise<ProviderSummary[]> {
    return (await this.json<{ data: ProviderSummary[] }>("GET", "/v1/providers", undefined, false)).data;
  }

  async provider(authority: string): Promise<ProviderDetail> {
    return this.json("GET", `/v1/providers/${encodeURIComponent(authority)}`, undefined, false);
  }

  async generation(id: string): Promise<Generation> {
    return this.json("GET", `/v1/generation?id=${encodeURIComponent(id)}`, undefined, false);
  }

  async networkStats(): Promise<NetworkStats> {
    return this.json("GET", "/v1/network/stats", undefined, false);
  }

  async status(): Promise<Status> {
    return this.json("GET", "/v1/status", undefined, false);
  }

  /** Planned capacity per model (`GET /v1/capacity`), or one model's plan. */
  async capacity(modelId?: string): Promise<unknown> {
    if (!modelId) return (await this.json<{ data: unknown[] }>("GET", "/v1/capacity", undefined, false)).data;
    return this.json("GET", `/v1/capacity/${modelId.split("/").map(encodeURIComponent).join("/")}`, undefined, false);
  }

  /** The latest admission and canary results for a provider. */
  async admission(provider: string): Promise<unknown> {
    return this.json("GET", `/v1/node/admission?provider=${encodeURIComponent(provider)}`, undefined, false);
  }

  /* ---------- wallet sign-in ---------- */

  async challenge(wallet: string): Promise<SigninChallenge> {
    return this.json("POST", "/v1/auth/challenge", { wallet }, false);
  }

  async verify(input: { message: string; token: string; signature: string }): Promise<SigninResult> {
    return this.json("POST", "/v1/auth/verify", input, false);
  }

  /**
   * Sign in with a Solana wallet: fetch a challenge, have the wallet sign it (`signMessage`, as wallet adapters
   * expose it), and verify. Returns the result and a client that uses the session token.
   */
  async signIn(wallet: string, signMessage: (message: Uint8Array) => Promise<Uint8Array | string> | Uint8Array | string): Promise<SigninResult & { client: CuspApi }> {
    const ch = await this.challenge(wallet);
    const sig = await signMessage(new TextEncoder().encode(ch.message));
    const signature = typeof sig === "string" ? sig : [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
    const r = await this.verify({ message: ch.message, token: ch.token, signature });
    return { ...r, client: this.withOptions({ apiKey: r.session }) };
  }

  /* ---------- keys and account (keys need a session token) ---------- */

  async keys(): Promise<ApiKeyRow[]> {
    return (await this.json<{ data: ApiKeyRow[] }>("GET", "/v1/keys")).data;
  }

  /**
   * A new key, optionally with spending rules (docs/spec.md section 10): only the owner's wallet session can set or
   * widen them, so an agent given the key cannot raise its own limits.
   */
  async createKey(name = "default", rules: KeyRules = {}): Promise<NewApiKey> {
    return this.json("POST", "/v1/keys", { name, ...rules });
  }

  /** Change a key's rules (a field left out stays, null clears it) or pause it (`paused: true`). Owner session only. */
  async updateKey(prefix: string, rules: KeyRules & { name?: string; paused?: boolean }): Promise<unknown> {
    return this.json("PATCH", `/v1/keys/${encodeURIComponent(prefix)}`, rules);
  }

  /** The state of an approval this key asked for (`approval_required`): resend the same body once it is `approved`. */
  async approval(id: string): Promise<Approval> {
    return this.json("GET", `/v1/approvals/${encodeURIComponent(id)}`);
  }

  async revokeKey(prefix: string): Promise<{ revoked: string }> {
    return this.json("DELETE", `/v1/keys/${encodeURIComponent(prefix)}`);
  }

  async account(): Promise<Account> {
    return this.json("GET", "/v1/account");
  }

  /** Claim the daily credit faucet (needs a session token). Refused with 409 while the wallet holds enough credits. */
  async claimFaucet(): Promise<FaucetResult> {
    return this.json("POST", "/v1/credits/faucet", {});
  }

  async usage(opts: { limit?: number; before?: number } = {}): Promise<UsageRow[]> {
    const q = new URLSearchParams();
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    if (opts.before !== undefined) q.set("before", String(opts.before));
    const qs = q.toString();
    return (await this.json<{ data: UsageRow[] }>("GET", `/v1/account/usage${qs ? `?${qs}` : ""}`)).data;
  }

  /**
   * The unsigned `open` of the account's leg-1 payment channel (spec section 7), for the wallet to sign and send.
   * Without `signer` it is operator mode (CUSP signs a voucher per request; deposit at most 5 USDC); with `signer`
   * (your session key) it is session mode. Then call `confirmChannel(channel)`.
   */
  async openChannel(body: { depositMicro: string; signer?: string; mint?: string }): Promise<ChannelOpenTx> {
    return this.json("POST", "/v1/account/channel/open", body);
  }

  /** Once the open (or a top-up) is on chain: attach the channel to the account, or refresh its deposit. */
  async confirmChannel(channel: string): Promise<ChannelAttached> {
    return this.json("POST", "/v1/account/channel/open", { channel });
  }

  /** The unsigned `top_up` of the account's channel (or `channel`), for the wallet to sign; then `confirmChannel`. */
  async topUpChannel(body: { amountMicro: string; channel?: string }): Promise<UnsignedTransaction & { channel: string; depositMicro: string }> {
    return this.json("POST", "/v1/account/channel/topup", body);
  }

  /** CUSP settles what was billed and closes the channel now, returning the rest of the deposit to the wallet. */
  async closeChannel(body: { channel?: string } = {}): Promise<ChannelClose> {
    return this.json("POST", "/v1/account/channel/close", body);
  }

  /* ---------- chat ---------- */

  private finish(request: ChatRequest, meta: CuspMeta | null, response: AssembledResponse): CheckResult {
    const check = meta
      ? checkCuspMeta(meta, { request, response, gatewayKey: this.opts.gatewayKey })
      : { ok: false, checks: [{ name: "cusp object present", ok: false }] };
    if (this.opts.strict && !check.ok) throw new CuspCheckError(check, meta);
    return check;
  }

  /** A non-streaming chat completion, with its receipt checked. */
  async chat(request: ChatRequest): Promise<ChatResult> {
    const body = { ...request, stream: false };
    const res = await this.raw("POST", "/v1/chat/completions", body);
    const completion = (await res.json()) as ChatCompletion;
    const meta = cuspOf(completion);
    return { completion, cusp: meta, check: this.finish(request, meta, assembledFromCompletion(completion)), headers: cuspHeaders(res.headers) };
  }

  /**
   * A streaming chat completion. Yields each chunk as it arrives (`onChunk`, or iterate `stream()`); resolves with the
   * reassembled answer and its checked receipt once the stream ends.
   */
  async chatStream(request: ChatRequest, onChunk?: (chunk: ChatChunk) => void): Promise<StreamResult> {
    const s = this.stream(request);
    for (;;) {
      const n = await s.next();
      if (n.done) return n.value;
      onChunk?.(n.value);
    }
  }

  /** Iterate a streaming chat completion chunk by chunk; the generator's return value is the `StreamResult`. */
  async *stream(request: ChatRequest): AsyncGenerator<ChatChunk, StreamResult> {
    const body = { ...request, stream: true };
    const res = await this.raw("POST", "/v1/chat/completions", body);
    if (!res.body) throw new Error("gateway returned no stream body");
    const chunks: ChatChunk[] = [];
    const a = new ChatAssembler();
    let meta: CuspMeta | null = null;
    let error: ChatChunk["error"] | null = null;
    for await (const data of sseData(res.body)) {
      if (data === "[DONE]") break;
      let chunk: ChatChunk;
      try {
        chunk = JSON.parse(data) as ChatChunk;
      } catch {
        continue;
      }
      if (chunk.error) error = chunk.error;
      chunks.push(chunk);
      a.push(chunk);
      meta = cuspOf(chunk) ?? meta;
      yield chunk;
    }
    const assembled = a.assembled();
    const first = chunks.find((c) => c.id);
    const completion: ChatCompletion = {
      id: first?.id ?? meta?.requestId ?? "",
      object: "chat.completion",
      created: first?.created ?? Math.floor(Date.now() / 1000),
      model: first?.model ?? request.model,
      choices: [{ index: 0, message: { role: "assistant", content: assembled.content, ...(assembled.reasoning !== null ? { reasoning_content: assembled.reasoning } : {}), ...(assembled.tool_calls ? { tool_calls: assembled.tool_calls } : {}) }, finish_reason: assembled.finish_reason }],
      usage: a.usage ?? undefined,
      ...(meta ? { cusp: meta } : {}),
    };
    if (error && !meta?.receipt) throw new CuspApiError(502, error.type ?? "provider_error", error.code ?? "stream_error", error.message, error);
    return { completion, chunks, cusp: meta, check: this.finish(request, meta, assembled), headers: cuspHeaders(res.headers) };
  }
}
