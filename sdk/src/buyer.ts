/**
 * `CuspBuyer`: the one flow every agent surface shares (MCP server, Agent Kit plugin, pay.sh house buyer).
 *
 *   1. find: `models()` and `endpoints(model)`: price split, quantization, tier, score, speed per provider;
 *   2. pay and call: `chat()` through the CUSP gateway with an API key (or a wallet that signs in for one);
 *   3. check: every answer's provider receipt and gateway countersignature are checked against the request sent and
 *      the bytes received (`@cusp/sdk/api`), and the result says so;
 *   4. look up: `generation(id)` returns any past request's receipt, and later its anchor proof and audit.
 *
 * Spend limits are enforced here, before a request is sent: a per-request `max_tokens` ceiling and a total budget.
 * `quote()` reads what a request would cost from the gateway's 402 before anything is spent, `verifyReceipt()` checks
 * any answer's signatures after the fact, and `topUp()` says how to add credits.
 *
 * Depends only on the SDK's fetch-based modules, so it runs in Node, browsers and Workers (the gateway's /mcp).
 */
import { CuspApi, CuspApiError, CUSP_API_URL, type ChatMessage, type Endpoint, type Model, type ProviderPreferences } from "./api";
import { checkCuspMeta, type CuspMeta } from "./response";
import { decodeB64Json, publicKeyOf, signDetached, type Ed25519Seed } from "./receipt-v1";

export interface CuspBuyerOptions {
  /** Gateway origin; default the public devnet gateway. */
  baseUrl?: string;
  /** A `cusp_sk_…` key. */
  apiKey?: string;
  /**
   * A wallet that signs in for an API key when none is given (starter test credits on first sign-in). Either a seed,
   * or a `signMessage` such as a wallet adapter's or Agent Kit's.
   */
  wallet?: Ed25519Seed | { publicKey: string; signMessage(message: Uint8Array): Promise<Uint8Array | string> | Uint8Array | string };
  /** Pin the gateway's countersigning key. */
  gatewayKey?: string;
  /** Ceiling on `max_tokens` for any request (default 2048). */
  maxTokensPerRequest?: number;
  /** Total micro-USDC this buyer may spend; requests are refused once it is reached. */
  budgetMicro?: bigint;
  fetch?: typeof fetch;
}

export interface ModelSummary {
  id: string;
  name: string | null;
  contextLength: number | null;
  licence: string;
  endpoints: number;
  /** Cheapest live price including fees, USDC per 1M tokens. */
  price: { prompt: string | null; completion: string | null };
  tiers: string[];
  supports: Model["cusp"]["supports"];
  /** Set on a community model: who published it, its file's sha256 and how fast it answers. */
  community?: { creator: string; fingerprint: string | null; speed: Model["cusp"]["speed"] | null };
}

export interface EndpointSummary {
  provider: string;
  name: string;
  operator: string;
  quantization: string;
  contextLength: number;
  price: { prompt: string; completion: string } | null;
  tier: string;
  scoreBps: number;
  ttftMs: number | null;
  tokensPerSecond: number | null;
  connected: boolean;
}

export interface ChatInput {
  model: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  provider?: ProviderPreferences;
  tools?: unknown[];
  responseFormat?: unknown;
  /** false turns a model's thinking off where it has a switch (Qwen3), so a short max_tokens still gets an answer. */
  thinking?: boolean;
  /** An approval the owner granted (`approval_required`): sent as `x-cusp-approval` with the same request. */
  approvalId?: string;
}

export interface ChatOutcome {
  text: string | null;
  reasoning: string | null;
  toolCalls: unknown[] | null;
  finishReason: string | null;
  requestId: string | null;
  /** The model that answered. */
  model: string;
  /** Why it is not the one asked for; null when it is. */
  fallbackReason: string | null;
  provider: string | null;
  manifestRoot: string | null;
  tier: string | null;
  costMicro: string;
  usage: { prompt: number; completion: number } | null;
  /** True when the receipt and countersignature check out against what was sent and received. */
  receiptOk: boolean;
  /** The names of any checks that failed. */
  failedChecks: string[];
  /** What `receiptOk` proves, and what it does not. */
  tierNote: string;
  spentMicro: string;
  /** Where the receipt is kept (`GET` it, or pass `requestId` to `verifyReceipt`). */
  receiptUrl: string | null;
  /**
   * What may still be spent after this answer: the least of the gateway's figure (credits or channel, and the key's
   * caps) and what is left of this buyer's own budget. Null when neither is known.
   */
  budgetLeftMicro: string | null;
}

/** A provider in the directory, with whether it is online now. */
export interface ProviderSummaryOut {
  provider: string;
  name: string;
  operator: string;
  /** Directory status: active, probation, unregistered, suspended. */
  status: string;
  online: boolean;
  nodes: number;
  models: string[];
  scoreBps: number;
  /** Serves only models its own operator published. */
  communityOnly: boolean;
}

/**
 * Why the gateway refuses a request before any money is held, the policy field it names and what would pass
 * (docs/agent-wallets.md). A refusal costs nothing. Agents branch on `code`; `rule` is the field the owner would change.
 */
export const REFUSALS: Record<string, { status: number; rule: string | null; next: string }> = {
  agent_revoked: { status: 401, rule: "revoked", next: "nothing: the key is dead; tell the owner" },
  agents_stopped: { status: 403, rule: "agents_stopped", next: "the owner resumes all agents" },
  agent_paused: { status: 403, rule: "paused", next: "the owner resumes this agent" },
  agent_expired: { status: 403, rule: "expires_at", next: "the owner moves expires_at" },
  model_not_allowed: { status: 403, rule: "allowed_models", next: "name a model in error.allowed_models, or cusp/auto to pick among them" },
  provider_not_allowed: { status: 403, rule: "allowed_providers", next: "wait for an allowed provider (error.live_providers is who is online), or the owner widens the list" },
  tier_not_allowed: { status: 403, rule: "min_tier", next: "an endpoint at error.min_tier must serve the model; error.best_tier is the best now" },
  price_above_key_limit: { status: 403, rule: "max_price", next: "error.cheapest is the cheapest offer; use it, or the owner raises max_price" },
  request_cap: { status: 403, rule: "request_cap_micro", next: "lower maxTokens or shorten the prompt until the worst case is under error.cap_micro" },
  approval_required: { status: 403, rule: "approval_above_micro", next: "tell the owner (error.approve_url); poll cusp_approval with error.approval_id; once approved resend the same request with approvalId" },
  approval_invalid: { status: 403, rule: "approval_above_micro", next: "see error.reason: waiting = keep polling cusp_approval; denied_by_owner = do not ask again for this; not_approved_in_time (nobody decided within the hour), not_used_in_time, already_used, different_request or costs_more = send the request without approvalId to ask anew" },
  agent_rate_limit: { status: 429, rule: "rate_limit_per_min", next: "wait error.retry_after_s seconds" },
  key_total_cap: { status: 403, rule: "total_cap_micro", next: "does not reset: stop and tell the owner" },
  key_spend_cap: { status: 429, rule: "daily_cap_micro", next: "wait for 00:00 UTC, or a cheaper request (error.left_micro is what is left)" },
  daily_spend_cap: { status: 429, rule: null, next: "the account's own daily cap: wait for 00:00 UTC" },
  insufficient_balance: { status: 402, rule: null, next: "lower maxTokens, or the owner adds credits (cusp_top_up); or pay per request with x402" },
};

/** A key's budget and rules as an agent should read them before spending. */
export interface BudgetView {
  account: string;
  mode: string;
  /** Micro-USDC. Credits not yet held by a request in flight. */
  creditsMicro: string;
  heldMicro: string;
  spentMicro: string;
  /** The key's policy, null for an app session. */
  rules: {
    requestCapMicro: string | null;
    dailyCapMicro: string | null;
    totalCapMicro: string | null;
    allowedModels: string[] | null;
    maxPrice: { prompt?: number; completion?: number } | null;
    backupModel: string | null;
    allowedProviders: string[] | null;
    minTier: string | null;
    rateLimitPerMin: number | null;
    /** Unix ms. */
    expiresAt: number | null;
    approvalAboveMicro: string | null;
    paused: boolean;
    spentTodayMicro: string;
    spentTotalMicro: string;
    dailyLeftMicro: string | null;
    totalLeftMicro: string | null;
    /** Spend above approvalAboveMicro that needs no asking, until expiresAt (unix ms); every cap still applies. */
    allowance: { leftMicro: string; expiresAt: number } | null;
  } | null;
  /** This buyer's (the MCP server's) own limits, set by whoever runs it. */
  local: { maxTokensPerRequest: number; budgetMicro: string | null; spentMicro: string; leftMicro: string | null };
  /** The least of every figure above (credits only in credits mode): the most the next requests may cost in total; null when nothing limits it. */
  leftMicro: string | null;
  refusals: typeof REFUSALS;
}

/** One way to pay for a request, from the gateway's 402 (`accepts`). */
export interface PaymentOption {
  scheme: string;
  network: string;
  /** Micro-USDC: the most the request can cost at its `max_tokens`. */
  amount: string;
  asset: string;
  assetName: string;
  payTo: string;
  extra: Record<string, unknown>;
}

export interface Quote {
  model: string;
  maxTokens: number;
  /** The most this request can cost, micro-USDC (the x402 `exact` amount). */
  maxCostMicro: string;
  maxCostUsdc: string;
  /** Every scheme and mint the gateway accepts for it, as offered. */
  options: PaymentOption[];
  /** The raw x402 v2 PaymentRequired object (for an x402 client). */
  paymentRequired: unknown;
  note: string;
}

export interface ReceiptCheck {
  requestId: string;
  model: string | null;
  provider: string | null;
  tier: string | null;
  costMicro: string | null;
  receiptOk: boolean;
  checks: { name: string; ok: boolean; detail?: string }[];
  failedChecks: string[];
  /** What was checked, and what a lookup by id cannot check. */
  scope: string;
  tierNote: string;
}

export interface TopUp {
  faucet: { how: string; amountUsdc: string; rule: string };
  deposit: { address: string; mints: { mint: string; name: string; tokenAccount: string; decimals: number }[]; minMicro: string; maxMicro: string; how: string } | { unavailable: string };
  payPerRequest: string;
  keys: string;
}

export const MINT_NAMES: Record<string, string> = {
  "2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum": "CUSP USDC",
  "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU": "Circle USDC",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "Circle USDC",
};

const usdc = (micro: bigint | string) => (Number(micro) / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");

export const SIGNED_TIER_NOTE = "signed: the provider claimed this model and manifest for this exact request and answer and cannot deny it; it does not prove the model ran";

const minOf = (xs: (string | null | undefined)[]): string | null => {
  const ns = xs.filter((x): x is string => typeof x === "string" && /^\d+$/.test(x)).map(BigInt);
  return ns.length ? ns.reduce((a, b) => (b < a ? b : a)).toString() : null;
};

export class CuspBuyer {
  private api: CuspApi;
  private spent = 0n;
  private signingIn: Promise<void> | null = null;
  /** With a budget, the last chat started: the next one waits for it, so its cost is known first. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: CuspBuyerOptions = {}) {
    const cap = opts.maxTokensPerRequest;
    if (cap !== undefined && !(Number.isInteger(cap) && cap > 0)) throw new Error("maxTokensPerRequest (CUSP_MAX_TOKENS) must be a positive whole number");
    this.api = new CuspApi({ baseUrl: opts.baseUrl ?? CUSP_API_URL, apiKey: opts.apiKey, gatewayKey: opts.gatewayKey, fetch: opts.fetch });
  }

  /** From env: CUSP_API_URL, CUSP_API_KEY, CUSP_GATEWAY_KEY, CUSP_MAX_TOKENS, CUSP_BUDGET_MICRO. */
  static fromEnv(env: Record<string, string | undefined> = process.env, wallet?: CuspBuyerOptions["wallet"]): CuspBuyer {
    return new CuspBuyer({
      baseUrl: env.CUSP_API_URL,
      apiKey: env.CUSP_API_KEY,
      gatewayKey: env.CUSP_GATEWAY_KEY,
      maxTokensPerRequest: env.CUSP_MAX_TOKENS ? Number(env.CUSP_MAX_TOKENS) : undefined,
      budgetMicro: env.CUSP_BUDGET_MICRO ? BigInt(env.CUSP_BUDGET_MICRO) : undefined,
      wallet,
    });
  }

  get baseUrl(): string {
    return this.api.baseUrl;
  }

  /** Whether this buyer can pay: it has a key, or a wallet to sign in for one. */
  get canSpend(): boolean {
    return !!this.opts.apiKey || !!this.opts.wallet;
  }

  get spentMicro(): bigint {
    return this.spent;
  }

  private async ensureKey(): Promise<void> {
    if (this.opts.apiKey) return;
    const w = this.opts.wallet;
    if (!w) throw new Error("no CUSP API key: set CUSP_API_KEY, or give the buyer a wallet to sign in with");
    this.signingIn ??= (async () => {
      const [pub, sign] =
        "seed" in w
          ? [publicKeyOf(w), (m: Uint8Array) => signDetached(w, m)]
          : [w.publicKey, (m: Uint8Array) => w.signMessage(m)];
      const r = await this.api.signIn(pub, sign);
      const { key } = await r.client.createKey("cusp-agents");
      this.opts.apiKey = key;
      this.api = this.api.withOptions({ apiKey: key });
    })();
    try {
      await this.signingIn;
    } catch (e) {
      this.signingIn = null;
      throw e;
    }
  }

  async models(): Promise<ModelSummary[]> {
    return (await this.api.models()).map((m) => ({
      id: m.id,
      name: m.name ?? null,
      contextLength: m.context_length ?? null,
      licence: m.cusp.licence,
      endpoints: m.cusp.endpoints,
      price: { prompt: m.cusp.pricing.prompt, completion: m.cusp.pricing.completion },
      tiers: m.cusp.tiers,
      supports: m.cusp.supports,
      ...(m.cusp.community ? { community: { creator: m.cusp.creator?.handle ?? m.owned_by, fingerprint: m.cusp.fingerprint ?? null, speed: m.cusp.speed ?? null } } : {}),
    }));
  }

  async endpoints(model: string): Promise<EndpointSummary[]> {
    return (await this.api.endpoints(model)).map((e: Endpoint) => ({
      provider: e.provider,
      name: e.name,
      operator: e.operator,
      quantization: e.quantization,
      contextLength: e.context_length,
      price: e.pricing ? { prompt: e.pricing.prompt, completion: e.pricing.completion } : null,
      tier: e.tier,
      scoreBps: e.score_bps,
      ttftMs: e.ttft_p50_ms,
      tokensPerSecond: e.tps_p50,
      connected: e.connected,
    }));
  }

  /**
   * One checked chat. With `budgetMicro` set, chats run one at a time: calls made together would otherwise all pass
   * the budget check before any of them had a cost. The last one may still end above the budget by its own cost.
   */
  chat(input: ChatInput): Promise<ChatOutcome> {
    if (this.opts.budgetMicro === undefined) return this.runChat(input);
    const next = this.turn.then(() => this.runChat(input));
    this.turn = next.catch(() => undefined);
    return next;
  }

  private async runChat(input: ChatInput): Promise<ChatOutcome> {
    const cap = this.opts.maxTokensPerRequest ?? 2048;
    const maxTokens = Math.min(input.maxTokens ?? cap, cap);
    if (this.opts.budgetMicro !== undefined && this.spent >= this.opts.budgetMicro) throw new Error(`budget reached: spent ${this.spent} of ${this.opts.budgetMicro} micro-USDC`);
    await this.ensureKey();
    const api = input.approvalId ? this.api.withOptions({ headers: { "x-cusp-approval": input.approvalId } }) : this.api;
    const r = await api.chatStream({
      model: input.model,
      messages: input.messages,
      max_tokens: maxTokens,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.tools ? { tools: input.tools } : {}),
      ...(input.responseFormat ? { response_format: input.responseFormat } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.thinking === false ? { reasoning: { effort: "none" } } : {}),
    });
    const cost = BigInt(r.cusp?.costMicro ?? "0");
    this.spent += cost;
    const m = r.completion.choices[0]?.message;
    const u = r.completion.usage;
    return {
      text: m?.content ?? null,
      reasoning: m?.reasoning_content ?? null,
      toolCalls: m?.tool_calls ?? null,
      finishReason: r.completion.choices[0]?.finish_reason ?? null,
      requestId: r.cusp?.requestId ?? r.headers.requestId,
      model: r.cusp?.model ?? input.model,
      fallbackReason: r.cusp?.fallback_reason ?? null,
      provider: r.cusp?.provider ?? null,
      manifestRoot: r.cusp?.manifestRoot ?? null,
      tier: r.cusp?.tier ?? null,
      costMicro: cost.toString(),
      usage: u ? { prompt: u.prompt_tokens ?? 0, completion: u.completion_tokens ?? 0 } : null,
      receiptOk: r.check.ok,
      failedChecks: r.check.checks.filter((c) => !c.ok).map((c) => c.name),
      tierNote: SIGNED_TIER_NOTE,
      spentMicro: this.spent.toString(),
      receiptUrl: r.headers.receiptUrl ?? (r.headers.requestId ? `${this.api.baseUrl}/v1/generation?id=${encodeURIComponent(r.headers.requestId)}` : null),
      // A gateway without cusp-budget-left-micro still sends the key's cap headers.
      budgetLeftMicro: minOf([r.headers.budgetLeftMicro, r.headers.keyDailyLeftMicro, r.headers.keyTotalLeftMicro, this.localLeft()]),
    };
  }

  /** What is left of this buyer's own budget; null without one. */
  private localLeft(): string | null {
    if (this.opts.budgetMicro === undefined) return null;
    const left = this.opts.budgetMicro - this.spent;
    return (left > 0n ? left : 0n).toString();
  }

  /** Every provider in the directory with whether it is online now; `model` keeps those serving it. */
  async providers(model?: string): Promise<ProviderSummaryOut[]> {
    const all = await this.api.providers();
    return all
      .filter((p) => !model || p.models.includes(model))
      .map((p) => ({ provider: p.provider, name: p.name, operator: p.operator, status: p.status, online: p.connected, nodes: p.nodes, models: p.models, scoreBps: p.score_bps, communityOnly: !!(p as { community_only?: boolean }).community_only }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  }

  /** The key's credits, rules and what is left under each, with this buyer's own limits: read before spending. */
  async budget(): Promise<BudgetView> {
    const a = await this.account();
    const k = a.key;
    const rules = k
      ? {
          requestCapMicro: k.request_cap_micro ?? null,
          dailyCapMicro: k.daily_cap_micro,
          totalCapMicro: k.total_cap_micro,
          allowedModels: k.allowed_models,
          maxPrice: k.max_price,
          backupModel: k.backup_model,
          allowedProviders: k.allowed_providers ?? null,
          minTier: k.min_tier ?? null,
          rateLimitPerMin: k.rate_limit_per_min ?? null,
          expiresAt: k.expires_at ?? null,
          approvalAboveMicro: k.approval_above_micro ?? null,
          paused: k.paused ?? false,
          spentTodayMicro: k.spent_today_micro, spentTotalMicro: k.spent_total_micro, dailyLeftMicro: k.daily_left_micro, totalLeftMicro: k.total_left_micro,
          allowance: k.allowance ? { leftMicro: k.allowance.left_micro, expiresAt: k.allowance.expires_at } : null }
      : null;
    const local = { maxTokensPerRequest: this.opts.maxTokensPerRequest ?? 2048, budgetMicro: this.opts.budgetMicro?.toString() ?? null, spentMicro: this.spent.toString(), leftMicro: this.localLeft() };
    return {
      account: a.account,
      mode: a.mode,
      creditsMicro: a.balance.creditsMicro,
      heldMicro: a.balance.heldMicro ?? "0",
      spentMicro: a.balance.spentMicro ?? "0",
      rules,
      local,
      leftMicro: minOf([a.mode === "credits" ? a.balance.creditsMicro : null, rules?.dailyLeftMicro ?? null, rules?.totalLeftMicro ?? null, local.leftMicro]),
      refusals: REFUSALS,
    };
  }

  /** The state of an approval this key asked for. */
  async approval(id: string) {
    await this.ensureKey();
    return this.api.approval(id);
  }

  async account() {
    await this.ensureKey();
    return this.api.account();
  }

  async generation(id: string) {
    return this.api.generation(id);
  }

  /**
   * What a request would cost before anything is spent: the same request is sent with no key, and the gateway's 402
   * names its price (the most it can cost at this `max_tokens`) and every way to pay it. Nothing is charged.
   */
  async quote(input: { model: string; maxTokens?: number; messages?: ChatMessage[] }): Promise<Quote> {
    const cap = this.opts.maxTokensPerRequest ?? 2048;
    const maxTokens = Math.min(input.maxTokens ?? cap, cap);
    const doFetch = this.opts.fetch ?? fetch;
    const res = await doFetch(`${this.api.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: input.model, messages: input.messages ?? [{ role: "user", content: "quote" }], max_tokens: maxTokens }),
    });
    const header = res.headers.get("payment-required");
    const text = await res.text();
    if (res.status !== 402 || !header) {
      let msg = text.slice(0, 300);
      try {
        msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? msg;
      } catch {
        /* not JSON */
      }
      throw new CuspApiError(res.status, "quote_error", String(res.status), `no price for ${input.model}: ${msg}`, text);
    }
    const pr = decodeB64Json<{ accepts?: { scheme: string; network: string; amount: string; asset: string; payTo: string; extra?: Record<string, unknown> }[] }>(header);
    const options = (pr.accepts ?? []).map((a) => ({ scheme: a.scheme, network: a.network, amount: a.amount, asset: a.asset, assetName: MINT_NAMES[a.asset] ?? a.asset, payTo: a.payTo, extra: a.extra ?? {} }));
    const exact = options.find((o) => o.scheme === "exact") ?? options[0];
    if (!exact) throw new Error("the gateway's 402 offered no way to pay");
    return {
      model: input.model,
      maxTokens,
      maxCostMicro: exact.amount,
      maxCostUsdc: usdc(exact.amount),
      options,
      paymentRequired: pr,
      note: "The most this request can cost at this max_tokens. With credits you pay what it actually used; with x402 exact you pay this amount.",
    };
  }

  /**
   * Check an answer's receipt after the fact: by `requestId` (the stored receipt and countersignature), or a `cusp`
   * object you kept. The provider's signature, the countersignature over the receipt and the billed amount are checked;
   * the request and response hashes need the bytes, so only the chat that received them checks those.
   */
  async verifyReceipt(input: { requestId?: string; cusp?: CuspMeta }): Promise<ReceiptCheck> {
    let meta: CuspMeta;
    if (input.cusp) meta = input.cusp;
    else if (input.requestId) {
      const g = await this.api.generation(input.requestId);
      meta = { requestId: g.id, provider: g.provider, model: g.model, manifestRoot: g.receipt?.receipt.manifestRoot ?? "", tier: g.tier, costMicro: g.cost_micro, receipt: g.receipt, countersignature: g.countersignature };
    } else throw new Error("give a requestId or a cusp object");
    const r = checkCuspMeta(meta, { gatewayKey: this.opts.gatewayKey });
    return {
      requestId: meta.requestId,
      model: meta.receipt?.receipt.model ?? meta.model ?? null,
      provider: meta.provider ?? null,
      tier: meta.tier ?? null,
      costMicro: meta.costMicro ?? null,
      receiptOk: r.ok,
      checks: r.checks,
      failedChecks: r.checks.filter((c) => !c.ok).map((c) => c.name),
      scope: "provider signature, receipt fields, gateway countersignature and billed amount; the request and response hashes are checked only by the chat that sent and received them",
      tierNote: SIGNED_TIER_NOTE,
    };
  }

  /** How to add credits: the daily faucet, the deposit address and mints, and paying per request with no key. */
  async topUp(): Promise<TopUp> {
    const doFetch = this.opts.fetch ?? fetch;
    let deposit: TopUp["deposit"];
    try {
      const res = await doFetch(`${this.api.baseUrl}/v1/credits/deposit`);
      if (!res.ok) throw new Error(`deposit address: ${res.status}`);
      const d = (await res.json()) as { address: string; mints: { mint: string; name?: string; tokenAccount: string; decimals: number }[]; minMicro: string; maxMicro: string };
      deposit = {
        address: d.address,
        mints: d.mints.map((m) => ({ mint: m.mint, name: MINT_NAMES[m.mint] ?? m.name ?? m.mint, tokenAccount: m.tokenAccount, decimals: m.decimals })),
        minMicro: d.minMicro,
        maxMicro: d.maxMicro,
        how: "Send one transfer of a listed mint to its tokenAccount from the wallet you sign in with, then POST /v1/credits/deposit { signature } signed in (or use https://cusp.fi/app/credits).",
      };
    } catch (e) {
      deposit = { unavailable: (e as Error).message };
    }
    return {
      faucet: { how: "POST /v1/credits/faucet with a wallet session, or the Claim button on https://cusp.fi/app/credits", amountUsdc: "5", rule: "once a day per wallet, while it holds less than 1 USDC" },
      deposit,
      payPerRequest: "No key needed: answer the 402 with an x402 PAYMENT-SIGNATURE (exact scheme, one TransferChecked); see https://cusp.fi/agents/developers.md section 4, or cusp_chat_x402 on the local stdio server.",
      keys: "Create an API key at https://cusp.fi/app/keys (Solana wallet sign-in).",
    };
  }

  async status() {
    return this.api.status();
  }
}
