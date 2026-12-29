/**
 * The app's one data layer: a typed client for the CUSP gateway (docs/spec.md section 10).
 *
 * Two sources, and the UI always says which one it is showing:
 * - `live`: the gateway at `baseUrl` (NEXT_PUBLIC_CUSP_API_URL, or a URL set in the app's data-source card).
 * - `sample`: the JSON in lib/cusp/fixtures, shaped exactly like the gateway's responses. Used when no gateway is
 *   configured, and per route when the gateway does not serve that route yet (it answers 404 `route_not_found`).
 *
 * Account routes never fall back: with a live gateway they fail loudly, and with no gateway they return the
 * sample account read-only.
 */
import type { WalletType } from "./stats-types";
import type {
  ApiAccount,
  ApiAdmission,
  ApiChallenge,
  ApiProviderActivity,
  ApiEndpoints,
  ApiGeneration,
  ApiKeyRow,
  KeyRules,
  AgentRules,
  ApiAgents,
  ApiAgentActivity,
  ApiAgentOutcomes,
  ApiAgentRecord,
  ApiAgentTx,
  ApiApproval,
  ApiModel,
  ApiNetworkLedger,
  ApiNetworkStats,
  ApiNewKey,
  ApiOnboarding,
  ApiQueuedOperator,
  ApiRecruiter,
  ApiReferral,
  ApiReferralProgram,
  ApiReferrals,
  ApiProviderDetail,
  ApiProviderLive,
  ApiProviderSummary,
  ApiDeposit,
  ApiDepositInfo,
  ApiDepositRow,
  ApiFaucet,
  ApiSignin,
  ApiStatus,
  ApiUsageRow,
  DevVault,
} from "./api-types";
import * as fx from "./fixtures";
import { ChatAssembler, SseParser } from "./stream";

export type Source = "live" | "sample";

export interface Sourced<T> {
  data: T;
  source: Source;
}

/** An error in the gateway's chat-completions shape: `{ error: { message, type, code } }`. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly type: string;
  /** Unix ms when a rate-limited call may be made again, when the gateway says. */
  readonly retryAt: number | null;

  constructor(status: number, code: string, message: string, type = "api_error", retryAt: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.type = type;
    this.retryAt = retryAt;
  }
}

export class SampleOnlyError extends Error {
  constructor(what: string) {
    super(`${what} needs a live gateway. This page is showing sample data.`);
    this.name = "SampleOnlyError";
  }
}

export interface ChatRequest {
  model: string;
  messages: { role: string; content: string }[];
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  seed?: number;
  provider?: Record<string, unknown>;
  /** More models to try, in order, when `model` cannot answer. */
  models?: string[];
  /** False: only the models named here may answer. */
  fallbacks?: boolean;
  stream?: boolean;
}

export interface ChatCallbacks {
  onDelta?: (a: ChatAssembler) => void;
  signal?: AbortSignal;
}

export interface ChatResult {
  assembler: ChatAssembler;
  headers: Record<string, string>;
  ttftMs: number | null;
  latencyMs: number;
}

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

export class CuspApi {
  readonly baseUrl: string | null;

  constructor(baseUrl: string | null) {
    this.baseUrl = baseUrl ? baseUrl.replace(/\/+$/, "") : null;
  }

  get source(): Source {
    return this.baseUrl ? "live" : "sample";
  }

  /** The base URL a developer pastes into their SDK. */
  get openaiBaseUrl(): string {
    return `${this.baseUrl ?? "https://<gateway>"}/v1`;
  }

  private async request<T>(path: string, init: RequestInit & { token?: string | null } = {}): Promise<T> {
    if (!this.baseUrl) throw new SampleOnlyError("This");
    const headers: Record<string, string> = { accept: "application/json" };
    if (init.body) headers["content-type"] = "application/json";
    if (init.token) headers.authorization = `Bearer ${init.token}`;
    const res = await fetch(`${this.baseUrl}${path}`, { cache: "no-store", ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
    if (!res.ok) throw await toError(res);
    return (await res.json()) as T;
  }

  /** Public read: live when served, sample when there is no gateway or the gateway lacks the route. */
  private async read<T>(path: string, sample: () => T): Promise<Sourced<T>> {
    if (!this.baseUrl) return { data: clone(sample()), source: "sample" };
    try {
      return { data: await this.request<T>(path), source: "live" };
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && e.code === "route_not_found") return { data: clone(sample()), source: "sample" };
      throw e;
    }
  }

  /* ---------- catalogue ---------- */

  async models(): Promise<Sourced<ApiModel[]>> {
    const r = await this.read<{ data: ApiModel[] }>("/v1/models", () => ({ data: fx.models }));
    return { data: r.data.data, source: r.source };
  }

  async endpoints(model: string, opts: { includeOffline?: boolean } = {}): Promise<Sourced<ApiEndpoints>> {
    const [author, slug] = model.split("/");
    return this.read<ApiEndpoints>(`/v1/models/${encodeURIComponent(author ?? "")}/${encodeURIComponent(slug ?? "")}/endpoints${opts.includeOffline ? "?all=1" : ""}`, () => {
      const data = fx.endpoints.filter((e) => e.model === model && (opts.includeOffline || e.connected));
      return { model, data };
    });
  }

  async providers(): Promise<Sourced<ApiProviderSummary[]>> {
    const r = await this.read<{ data: ApiProviderSummary[] }>("/v1/providers", () => ({ data: fx.providers }));
    return { data: r.data.data, source: r.source };
  }

  async provider(authority: string): Promise<Sourced<ApiProviderDetail>> {
    return this.read<ApiProviderDetail>(`/v1/providers/${encodeURIComponent(authority)}`, () => {
      const p = fx.providerDetails[authority];
      if (!p) throw new ApiError(404, "provider_not_found", "no such provider");
      return p;
    });
  }

  /**
   * What changed for a provider, cheap enough to ask every few seconds. Null from a gateway without the route: the
   * pages then refresh on a timer.
   */
  async live(authority: string): Promise<Sourced<ApiProviderLive | null>> {
    return this.read<ApiProviderLive | null>(`/v1/providers/${encodeURIComponent(authority)}/live`, () => null);
  }

  async generation(id: string): Promise<Sourced<ApiGeneration>> {
    return this.read<ApiGeneration>(`/v1/generation?id=${encodeURIComponent(id)}`, () => {
      const g = fx.generations[id];
      if (!g) throw new ApiError(404, "generation_not_found", "no such generation");
      return g;
    });
  }

  networkStats(): Promise<Sourced<ApiNetworkStats>> {
    return this.read<ApiNetworkStats>("/v1/network/stats", () => fx.networkStats);
  }

  status(): Promise<Sourced<ApiStatus>> {
    return this.read<ApiStatus>("/v1/status", () => fx.status);
  }

  networkLedger(): Promise<Sourced<ApiNetworkLedger>> {
    return this.read<ApiNetworkLedger>("/v1/network/ledger", () => fx.networkLedger);
  }

  /**
   * The verifier's latest admission and canary reports for a provider (docs/spec.md section 10). Accepts the same
   * answers as the node (`{ reports }`, `{ admission }`, an array or one report); a 404 that is not a missing route
   * means nothing has run yet.
   */
  async admission(provider: string): Promise<Sourced<ApiAdmission[]>> {
    try {
      const r = await this.read<unknown>(`/v1/node/admission?provider=${encodeURIComponent(provider)}`, () => fx.admission.filter((a) => a.provider === provider || provider === fx.SAMPLE_PROVIDER));
      return { data: parseAdmission(r.data), source: r.source };
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return { data: [], source: "live" };
      throw e;
    }
  }

  /** Not served yet: the provider dashboard's nodes, last 24 hours, recent errors and earnings. */
  activity(provider: string): Promise<Sourced<ApiProviderActivity>> {
    return this.read<ApiProviderActivity>(`/v1/providers/${encodeURIComponent(provider)}/activity`, () => ({ ...fx.activity, provider }));
  }

  /** Where a provider stands on the way to earning. Null with no gateway, or one that does not serve it. */
  onboarding(provider: string): Promise<Sourced<ApiOnboarding | null>> {
    return this.read<ApiOnboarding | null>(`/v1/providers/${encodeURIComponent(provider)}/onboarding`, () => null);
  }

  /** Asks the gateway to read this provider from chain now, instead of at its next scheduled look. */
  syncProvider(provider: string): Promise<{ registered: boolean; status: string | null; signers: string[] }> {
    return this.request(`/v1/providers/${encodeURIComponent(provider)}/sync`, { method: "POST" });
  }

  /** The node's receipt key signs its own registration (hex ed25519 over the transaction message). */
  cosign(session: string, provider: string, node: string, message: string): Promise<{ signature: string }> {
    return this.request(`/v1/providers/${encodeURIComponent(provider)}/nodes/${encodeURIComponent(node)}/cosign`, { method: "POST", token: session, body: JSON.stringify({ message }) });
  }

  /** SOL and CUSP USDC for a new provider's first stake (rate limited by the gateway). */
  fundProvider(session: string, provider: string): Promise<{ signature: string; usdc_micro: string; lamports: string }> {
    return this.request(`/v1/providers/${encodeURIComponent(provider)}/fund`, { method: "POST", token: session });
  }

  /** A provider's invite code, who invited it and whom it invited. Null with no gateway, or one that does not serve referrals. */
  referrals(provider: string): Promise<Sourced<ApiReferrals | null>> {
    return this.read<ApiReferrals | null>(`/v1/providers/${encodeURIComponent(provider)}/referrals`, () => null);
  }

  /** What referrals pay. Null with no gateway, or one from before they paid. */
  async referralProgram(): Promise<Sourced<ApiReferralProgram | null>> {
    try {
      return await this.read<ApiReferralProgram | null>("/v1/referrals/program", () => null);
    } catch (e) {
      if (e instanceof ApiError && e.status < 500) return { data: null, source: "live" };
      throw e;
    }
  }

  /** Providers whose invites counted, ranked. */
  recruiters(): Promise<Sourced<{ data: ApiRecruiter[]; total: number }>> {
    return this.read("/v1/referrals/leaderboard", () => ({ data: [], total: 0 }));
  }

  /** Independent providers in the order CUSP looks at them for admission as invited operators. */
  operatorQueue(): Promise<Sourced<{ data: ApiQueuedOperator[] }>> {
    return this.read("/v1/referrals/queue", () => ({ data: [] }));
  }

  /** Links the provider's own Solana Agent Registry entry; the gateway checks on chain that its wallet owns it. */
  linkAgent(session: string, provider: string, asset: string): Promise<{ provider: string; asset: string }> {
    return this.request(`/v1/providers/${encodeURIComponent(provider)}/agent`, { method: "POST", token: session, body: JSON.stringify({ asset }) });
  }

  /** Makes the provider's invite code if it has none; returns it either way. */
  referralCode(session: string, provider: string): Promise<{ provider: string; code: string }> {
    return this.request(`/v1/providers/${encodeURIComponent(provider)}/referrals/code`, { method: "POST", token: session });
  }

  /** Who an invite code belongs to. */
  invite(code: string): Promise<{ code: string; provider: string; name: string | null }> {
    return this.request(`/v1/referrals/${encodeURIComponent(code)}`);
  }

  /** Records that this network opened an invite link (counted once per network). */
  openInvite(code: string): Promise<{ code: string; first: boolean }> {
    return this.request(`/v1/referrals/${encodeURIComponent(code)}/open`, { method: "POST" });
  }

  /** The signed-in wallet accepts an invite. */
  acceptInvite(session: string, code: string): Promise<{ invitee: string; invited_by: ApiReferral }> {
    return this.request("/v1/referrals/claim", { method: "POST", token: session, body: JSON.stringify({ code }) });
  }

  devVaults(): Promise<Sourced<DevVault[]>> {
    return this.read<DevVault[]>("/v1/dev/vaults", () => fx.devVaults);
  }

  /* ---------- accounts ---------- */

  challenge(wallet: string): Promise<ApiChallenge> {
    return this.request<ApiChallenge>("/v1/auth/challenge", { method: "POST", body: JSON.stringify({ wallet }) });
  }

  verify(input: { message: string; token: string; signature: string; wallet?: WalletType }): Promise<ApiSignin> {
    return this.request<ApiSignin>("/v1/auth/verify", { method: "POST", body: JSON.stringify(input) });
  }

  /** Email sign-in: a Privy access token in place of a wallet signature. `wallet` is the one the app shows. */
  verifyEmail(input: { token: string; wallet: string }): Promise<ApiSignin> {
    return this.request<ApiSignin>("/v1/auth/privy", { method: "POST", body: JSON.stringify(input) });
  }

  async account(token: string | null): Promise<Sourced<ApiAccount>> {
    if (!this.baseUrl) return { data: clone(fx.account), source: "sample" };
    return { data: await this.request<ApiAccount>("/v1/account", { token }), source: "live" };
  }

  async usage(token: string | null, opts: { limit?: number; before?: number } = {}): Promise<Sourced<ApiUsageRow[]>> {
    if (!this.baseUrl) return { data: clone(fx.usage), source: "sample" };
    const q = new URLSearchParams();
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.before) q.set("before", String(opts.before));
    const r = await this.request<{ data: ApiUsageRow[] }>(`/v1/account/usage${q.size ? `?${q}` : ""}`, { token });
    return { data: r.data, source: "live" };
  }

  async keys(session: string | null): Promise<Sourced<ApiKeyRow[]>> {
    if (!this.baseUrl) return { data: clone(fx.keys), source: "sample" };
    const r = await this.request<{ data: ApiKeyRow[] }>("/v1/keys", { token: session });
    return { data: r.data, source: "live" };
  }

  createKey(session: string, name: string, rules: Partial<KeyRules> = {}): Promise<ApiNewKey> {
    if (!this.baseUrl) throw new SampleOnlyError("Creating a key");
    return this.request<ApiNewKey>("/v1/keys", { method: "POST", token: session, body: JSON.stringify({ name, ...rules }) });
  }

  /** Changes a key's rules. The gateway follows within 30 seconds. */
  updateKey(session: string, prefix: string, rules: KeyRules): Promise<ApiKeyRow> {
    if (!this.baseUrl) throw new SampleOnlyError("Changing a key");
    return this.request<ApiKeyRow>(`/v1/keys/${encodeURIComponent(prefix)}`, { method: "PATCH", token: session, body: JSON.stringify(rules) });
  }

  /** Claims free credits for a signed-in wallet whose balance is nearly empty (rate limited by the gateway). */
  faucet(session: string): Promise<ApiFaucet> {
    if (!this.baseUrl) throw new SampleOnlyError("Claiming credits");
    return this.request<ApiFaucet>("/v1/credits/faucet", { method: "POST", token: session });
  }

  /** Where top-ups go and which coins are accepted. */
  async depositInfo(): Promise<Sourced<ApiDepositInfo | null>> {
    if (!this.baseUrl) return { data: null, source: "sample" };
    return { data: await this.request<ApiDepositInfo>("/v1/credits/deposit"), source: "live" };
  }

  /** Credits a confirmed top-up transfer (idempotent per signature). */
  deposit(session: string, signature: string): Promise<ApiDeposit> {
    if (!this.baseUrl) throw new SampleOnlyError("Topping up");
    return this.request<ApiDeposit>("/v1/credits/deposit", { method: "POST", token: session, body: JSON.stringify({ signature }) });
  }

  async deposits(token: string | null): Promise<Sourced<ApiDepositRow[]>> {
    if (!this.baseUrl || !token) return { data: [], source: "sample" };
    const r = await this.request<{ data: ApiDepositRow[] }>("/v1/account/deposits", { token });
    return { data: r.data, source: "live" };
  }

  /** Ends every session of this account issued before now (API keys keep working). */
  signout(session: string): Promise<{ signed_out: string }> {
    if (!this.baseUrl) throw new SampleOnlyError("Signing out");
    return this.request<{ signed_out: string }>("/v1/auth/signout", { method: "POST", token: session });
  }

  /* ---------- agent wallets (docs/agent-wallets.md) ---------- */

  /** The keys with their rules and spend, and whether the owner stopped every agent. */
  async agents(session: string | null): Promise<Sourced<ApiAgents>> {
    if (!this.baseUrl) return { data: { keys: clone(fx.keys), stoppedAt: null }, source: "sample" };
    const r = await this.request<{ data: ApiKeyRow[]; agents_stopped_at?: number | null }>("/v1/keys", { token: session });
    return { data: { keys: r.data, stoppedAt: r.agents_stopped_at ?? null }, source: "live" };
  }

  createAgent(session: string, name: string, rules: Partial<KeyRules & AgentRules>): Promise<ApiNewKey> {
    if (!this.baseUrl) throw new SampleOnlyError("Creating an agent");
    return this.request<ApiNewKey>("/v1/keys", { method: "POST", token: session, body: JSON.stringify({ name, ...rules }) });
  }

  /** Changes an agent's rules or pauses it. A pause takes effect at once. */
  updateAgent(session: string, prefix: string, patch: Partial<KeyRules & AgentRules> & { paused?: boolean }): Promise<ApiKeyRow> {
    if (!this.baseUrl) throw new SampleOnlyError("Changing an agent");
    return this.request<ApiKeyRow>(`/v1/keys/${encodeURIComponent(prefix)}`, { method: "PATCH", token: session, body: JSON.stringify(patch) });
  }

  async agentActivity(session: string | null, prefix: string): Promise<Sourced<ApiAgentActivity | null>> {
    if (!this.baseUrl) return { data: null, source: "sample" };
    return { data: await this.request<ApiAgentActivity>(`/v1/keys/${encodeURIComponent(prefix)}/activity?limit=50`, { token: session }), source: "live" };
  }

  /** The account-wide kill switch: every key stops at once, until resumed. */
  setAgentsStopped(session: string, stopped: boolean): Promise<{ agents_stopped_at: number | null }> {
    if (!this.baseUrl) throw new SampleOnlyError(stopped ? "Stopping agents" : "Resuming agents");
    return this.request(`/v1/agents/${stopped ? "stop" : "resume"}`, { method: "POST", token: session });
  }

  /** A transaction for the owner to sign: register the agent, sign its rules, revoke it, or fund its channel. */
  agentTx(session: string, prefix: string, step: "register" | "policy" | "revoke" | "fund", body: { agent_key?: string; amount_micro?: string; mint?: string } = {}): Promise<ApiAgentTx> {
    if (!this.baseUrl) throw new SampleOnlyError("Registering an agent");
    return this.request<ApiAgentTx>(`/v1/keys/${encodeURIComponent(prefix)}/onchain/${step}`, { method: "POST", token: session, body: JSON.stringify(body) });
  }

  /** Have the gateway read what landed on chain. */
  confirmAgentTx(session: string, prefix: string, body: { agent_key?: string; signature?: string; channel?: string } = {}): Promise<ApiKeyRow> {
    if (!this.baseUrl) throw new SampleOnlyError("Registering an agent");
    return this.request<ApiKeyRow>(`/v1/keys/${encodeURIComponent(prefix)}/onchain/confirm`, { method: "POST", token: session, body: JSON.stringify(body) });
  }

  /** Settle what the agent spent and return the rest of the channel to the owner's wallet. */
  closeChannel(session: string, channel: string): Promise<{ closed: boolean; by: "cusp" | "wallet"; detail?: string }> {
    if (!this.baseUrl) throw new SampleOnlyError("Closing a channel");
    return this.request("/v1/account/channel/close", { method: "POST", token: session, body: JSON.stringify({ channel }) });
  }

  async agentRecord(agent: string): Promise<Sourced<ApiAgentRecord | null>> {
    if (!this.baseUrl) return { data: null, source: "sample" };
    return { data: await this.request<ApiAgentRecord>(`/v1/agents/${encodeURIComponent(agent)}`), source: "live" };
  }

  async agentOutcomes(agent: string): Promise<Sourced<ApiAgentOutcomes | null>> {
    if (!this.baseUrl) return { data: null, source: "sample" };
    return { data: await this.request<ApiAgentOutcomes>(`/v1/agents/${encodeURIComponent(agent)}/outcomes`), source: "live" };
  }

  async approvals(session: string | null): Promise<Sourced<ApiApproval[]>> {
    if (!this.baseUrl) return { data: [], source: "sample" };
    const r = await this.request<{ data: ApiApproval[] }>("/v1/approvals?status=pending&limit=200", { token: session });
    return { data: r.data, source: "live" };
  }

  /** Decides the named requests, and returns how many were still waiting. */
  async decideApprovals(session: string, ids: string[], decision: "approve" | "deny"): Promise<number> {
    if (!this.baseUrl) throw new SampleOnlyError("Deciding an approval");
    let decided = 0;
    for (let i = 0; i < ids.length; i += 90) decided += (await this.request<{ decided: string[] }>("/v1/approvals/decide", { method: "POST", token: session, body: JSON.stringify({ decision, ids: ids.slice(i, i + 90) }) })).decided.length;
    return decided;
  }

  /** Approves one and raises its agent's ask-above amount. `ask_above` is what changed, null when it was already as high. */
  approveSimilar(session: string, id: string, askAboveMicro: string): Promise<ApiApproval & { ask_above: { previous_micro: string; micro: string } | null }> {
    if (!this.baseUrl) throw new SampleOnlyError("Deciding an approval");
    return this.request(`/v1/approvals/${encodeURIComponent(id)}/approve`, { method: "POST", token: session, body: JSON.stringify({ ask_above_micro: askAboveMicro }) });
  }

  /** Lets an agent spend up to an amount for some minutes without asking; null ends it. */
  setAllowance(session: string, prefix: string, allowance: { amountMicro: string; minutes: number } | null): Promise<ApiKeyRow> {
    if (!this.baseUrl) throw new SampleOnlyError("Changing an agent");
    const path = `/v1/keys/${encodeURIComponent(prefix)}/allowance`;
    return this.request<ApiKeyRow>(path, allowance ? { method: "POST", token: session, body: JSON.stringify({ amount_micro: allowance.amountMicro, minutes: allowance.minutes }) } : { method: "DELETE", token: session });
  }

  revokeKey(session: string, prefix: string): Promise<{ revoked: string }> {
    if (!this.baseUrl) throw new SampleOnlyError("Revoking a key");
    return this.request<{ revoked: string }>(`/v1/keys/${encodeURIComponent(prefix)}`, { method: "DELETE", token: session });
  }

  /* ---------- chat ---------- */

  /** Stream a chat completion, assembling it as it arrives. */
  async chat(token: string, body: ChatRequest, cb: ChatCallbacks = {}): Promise<ChatResult> {
    if (!this.baseUrl) throw new SampleOnlyError("Sending a prompt");
    const t0 = performance.now();
    const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, accept: "text/event-stream" },
      body: JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } }),
      signal: cb.signal,
    });
    if (!res.ok) throw await toError(res);
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      if (k.startsWith("cusp-")) headers[k] = v;
    });
    const a = new ChatAssembler();
    const parser = new SseParser();
    let ttft: number | null = null;
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done } = await reader.read();
      const datas = done ? parser.flush() : parser.push(value);
      for (const d of datas) {
        if (a.pushData(d) && ttft === null) ttft = performance.now() - t0;
      }
      if (datas.length) cb.onDelta?.(a);
      if (done) break;
    }
    return { assembler: a, headers, ttftMs: ttft, latencyMs: performance.now() - t0 };
  }
}

/** Latest report per model and manifest, from any of the answer shapes the node accepts (node/src/admission.ts). */
export function parseAdmission(j: unknown): ApiAdmission[] {
  if (!j) return [];
  const o = j as { reports?: unknown; admission?: unknown };
  const raw = Array.isArray(j) ? j : o.reports !== undefined ? o.reports : o.admission !== undefined ? o.admission : j;
  const list = (Array.isArray(raw) ? raw : [raw]).filter((x): x is ApiAdmission => !!x && typeof x === "object" && typeof (x as ApiAdmission).model === "string" && typeof (x as ApiAdmission).passed === "boolean" && Array.isArray((x as ApiAdmission).checks));
  const latest = new Map<string, ApiAdmission>();
  for (const r of list) {
    const k = `${r.model}@${r.manifestRoot}`;
    if (!latest.has(k) || latest.get(k)!.at < r.at) latest.set(k, r);
  }
  return [...latest.values()].sort((a, b) => a.model.localeCompare(b.model));
}

async function toError(res: Response): Promise<ApiError> {
  let body: { error?: { message?: string; type?: string; code?: string; retry_at?: number } } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    /* not JSON */
  }
  const e = body.error ?? {};
  return new ApiError(res.status, e.code ?? `http_${res.status}`, e.message ?? `${res.status} ${res.statusText}`, e.type, typeof e.retry_at === "number" ? e.retry_at : null);
}

/** Display split of an endpoint's shown price: provider, CUSP fee, model developer share, royalty (spec section 3). */
export function priceSplit(shown: string, provider: string, feeBps = 200, devBps = 100): { provider: number; cusp: number; developer: number; royalty: number; total: number } {
  const total = Number(shown);
  const p = Number(provider);
  const cusp = (p * feeBps) / 10_000;
  const developer = (p * devBps) / 10_000;
  const royalty = Math.max(0, Math.round((total - p - cusp - developer) * 1e6) / 1e6);
  return { provider: p, cusp, developer, royalty, total };
}
