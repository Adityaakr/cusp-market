/**
 * CUSP gateway: one OpenAI-compatible endpoint in front of every bonded provider.
 *
 * - Authenticates every request that spends: it must be signed by the voucher signer of the buyer's channel
 *   (`x-cusp-auth`), and only channels that key signs for can pay. The `x-cusp-buyer` header alone proves nothing.
 * - Validates each request against the model's manifest before routing, so a bad request reaches no provider.
 * - Routes each request to the best provider the buyer holds claims on (health, then CUSP Score, then balance),
 *   failing over to the next when a provider does not serve. Providers see the request and an opaque request id,
 *   never the buyer, block or channel.
 * - Checks the buyer's channel balance and that every earlier request is covered by a buyer-signed voucher, and
 *   serves one request at a time per channel (credit is one request deep).
 * - Reaches each provider through its off-chain manifest (POST /cusp/manifests), used only while its hash matches
 *   the provider's `manifest_hash` on chain and every key in it is registered there.
 * - Classifies provider failures (see policy.ts): only failures that are the provider's fault become misses, sized
 *   at the prompt plus the model's median completion, at most five per channel per hour.
 * - Meters every response with the model's tokenizer, bills the lower of its count and the provider's, and flags a
 *   deviation beyond max(1%, 32 tokens).
 * - Verifies the provider-signed receipt against the chain (registered receipt keys, reference weights) and the
 *   request and response, meters the tokens it records, and returns it to the buyer as proof of which model served.
 * - Settles the latest vouchers on chain with `settle_batch`, grouped by block (burning claims, releasing escrow to
 *   providers). A voucher the program skips, or one that can no longer settle, raises an alert; it is never marked
 *   settled.
 * - Runs the verification service: health probes, latency, spot checks against reference outputs, and reports
 *   missed deliveries. These are the on-chain CUSP Score inputs.
 *
 *   tsx src/gateway.ts --port 18080 --relayer relayer.json --attestor attestor.json --data ./.local
 *     [--cluster localnet|mainnet-beta] [--rpc <url>] [--program-id <pubkey>] [--indexer <url> [--forbid-gpa]]
 *
 * With --indexer (or CUSP_INDEXER) every list read (models, providers, blocks, channels, listings) goes to the CUSP
 * indexer instead of RPC getProgramAccounts, each one requiring the indexer to have applied the current confirmed
 * slot. --forbid-gpa (or CUSP_FORBID_GPA=1) makes any getProgramAccounts call from the gateway throw: the M8 gate.
 *
 * The cluster defaults to localnet. On any other cluster the gateway checks that the on-chain config settles in that
 * cluster's USDC, does not run the stub-model spot checks (they only make sense against local stub models) and does
 * not offer the manual POST /cusp/settle and /cusp/attest triggers.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";

import {
  blockClock,
  canonicalJson,
  checkManifest,
  clusterConfig,
  Connection,
  createCuspClient,
  forbidGetProgramAccounts,
  HEADERS,
  isLoopbackUrl,
  indexerAccounts,
  keypairWallet,
  outputVerification,
  PublicKey,
  realMoneyViolations,
  REQUEST_AUTH_MAX_SKEW_SECS,
  requestHash,
  responseHash,
  sha256Hex,
  verifyReceipt,
  verifyRequestAuth,
  verifyVoucher,
  type ConfigView,
  voucherExpiry,
  type BlockView,
  type ChannelView,
  type ClusterName,
  type CuspClient,
  type ModelView,
  type ProviderManifest,
  type ProviderView,
  type SignedReceipt,
  type Voucher,
} from "@cusp/sdk";
import { MAINNET_USDC_MINT } from "@cusp/sdk";
import { loadKeypair } from "@cusp/sdk/node";

import { loadReadings } from "./agent-registry/readings";
import {
  classifyFailure,
  CompletionStats,
  generationTimeoutMs,
  graceStatus,
  InflightLocks,
  kindForStatus,
  manifestFor,
  Meter,
  MissLimiter,
  missTokens,
  NonceCache,
  ThroughputTracker,
  validateChat,
  type OutcomeKind,
} from "./policy";
import { fetchWithTimeout, flags, jsonSafe, need, serve, type Reply } from "./shared/http";
import { stubComplete } from "./shared/stub-llm";
import { frontDoorFromEnv } from "./spot/front-door";

const f = flags();
const port = Number(f.port ?? process.env.GATEWAY_PORT ?? 18080);
const cluster = clusterConfig((f.cluster ?? process.env.CUSP_CLUSTER ?? "localnet") as ClusterName, f.rpc ?? process.env.CUSP_RPC);
const rpc = cluster.rpcUrl;
const programIdFlag = f["program-id"] ?? process.env.CUSP_PROGRAM_ID;
const programId = programIdFlag ? new PublicKey(programIdFlag) : undefined;
/** Stub spot checks compare against the local deterministic stub; they never run against a public cluster. */
const stubSpotChecks = cluster.name === "localnet";
const dataDir = f.data ?? process.env.GATEWAY_DATA ?? ".local/gateway";
/** Solana Agent Registry (8004) readings by provider, written by `src/agent-registry/cli.ts read --save`. */
const agentRegistryFile = f["agent-registry"] ?? process.env.CUSP_8004_READINGS ?? join(dataDir, "agent-registry.json");
const settleMs = Number(f["settle-ms"] ?? 4_000);
const attestMs = Number(f["attest-ms"] ?? 5_000);
mkdirSync(dataDir, { recursive: true });

const connection = new Connection(rpc, "confirmed");
const indexerUrl = f.indexer ?? process.env.CUSP_INDEXER;
const indexer = indexerUrl ? indexerAccounts(indexerUrl, { connection }) : undefined;
const forbidGpa = "forbid-gpa" in f || process.env.CUSP_FORBID_GPA === "1";
if (forbidGpa) {
  if (!indexer) throw new Error("--forbid-gpa needs --indexer: list reads have nowhere else to go");
  forbidGetProgramAccounts(connection);
}
const relayer: CuspClient = createCuspClient({ connection, programId, accounts: indexer, wallet: keypairWallet(loadKeypair(need(f, "relayer", "GATEWAY_RELAYER"))) });
const attestor: CuspClient = createCuspClient({ connection, programId, accounts: indexer, wallet: keypairWallet(loadKeypair(need(f, "attestor", "GATEWAY_ATTESTOR"))) });

const log = (msg: string) => console.log(`[gateway] ${msg}`);
// The spot lane's 402 front door (CUSP_SPOT_FRONT_DOOR=1): a request with no buyer header pays per call over
// x402 `upto` or an MPP `session` instead of being refused (gateway/src/spot/front-door.ts).
const frontDoor = frontDoorFromEnv(process.env, { connection, mint: cluster.usdcMint ?? MAINNET_USDC_MINT, cluster: cluster.name, loadKeypair });
const record = (file: string, entry: unknown) => appendFileSync(join(dataDir, file), JSON.stringify(entry, jsonSafe) + "\n");

/**
 * Real money means any RPC off this machine. The gateway then refuses to start on a config below the real-money
 * floors (72 h windows and a 1,000 USDC bond by default; at least 48 h), and refuses models it cannot meter itself.
 */
const realMoney = !isLoopbackUrl(rpc);
if (realMoney) {
  const violations = realMoneyViolations(await relayer.getConfig());
  if (violations.length) {
    console.error(`[gateway] refusing to start against ${rpc}: the protocol config is below the real-money floors:\n  - ${violations.join("\n  - ")}`);
    process.exit(1);
  }
}

let configCache: { at: number; config: ConfigView } | null = null;
async function getConfig(): Promise<ConfigView> {
  if (configCache && Date.now() - configCache.at < 60_000) return configCache.config;
  configCache = { at: Date.now(), config: await relayer.getConfig() };
  return configCache.config;
}

// ---------------------------------------------------------------- alerts

interface Alert {
  at: number;
  kind: "voucher_past_grace" | "voucher_near_grace" | "miss_past_grace" | "token_deviation";
  channel?: string;
  provider?: string;
  detail: string;
}
const alerts: Alert[] = [];
const alerted = new Set<string>();
/** Loud, recorded and kept for /cusp/status. `once` dedupes an alert that would repeat every settle pass. */
function alert(a: Omit<Alert, "at">, once?: string) {
  if (once) {
    if (alerted.has(once)) return;
    alerted.add(once);
  }
  const full = { at: Date.now(), ...a };
  alerts.push(full);
  if (alerts.length > 500) alerts.shift();
  record("alerts.jsonl", full);
  console.error(`[gateway] ALERT ${a.kind}${a.channel ? ` on ${a.channel}` : ""}: ${a.detail}`);
}

// ---------------------------------------------------------------- market snapshot

interface Market {
  at: number;
  now: number;
  /** Each block's clock (`now` less protocol halts since it was listed), by block address. */
  clocks: Map<string, number>;
  models: Map<string, ModelView>; // by model id
  modelsByAddress: Map<string, ModelView>;
  providers: Map<string, ProviderView>;
  blocks: Map<string, BlockView>;
}

let market: Market | null = null;
async function getMarket(maxAgeMs = 1_500): Promise<Market> {
  if (market && Date.now() - market.at < maxAgeMs) return market;
  const [models, providers, blocks, now, config] = await Promise.all([relayer.listModels(), relayer.listProviders(), relayer.listBlocks(), relayer.chainTime(), relayer.getConfig()]);
  const halt = { ...config, paused: config.pauseSet };
  market = {
    at: Date.now(),
    now,
    clocks: new Map(blocks.map((b) => [b.address.toBase58(), blockClock(b, halt, now)])),
    models: new Map(models.map((m) => [m.modelId, m])),
    modelsByAddress: new Map(models.map((m) => [m.address.toBase58(), m])),
    providers: new Map(providers.map((p) => [p.address.toBase58(), p])),
    blocks: new Map(blocks.map((b) => [b.address.toBase58(), b])),
  };
  return market;
}

/** Whether the block is delivering, on its own clock (protocol halts stop it, as on chain). */
function inWindow(b: BlockView, mk: Market): boolean {
  const t = mk.clocks.get(b.address.toBase58()) ?? mk.now;
  return b.state === "cleared" && t >= b.windowStart && t <= b.windowEnd;
}

// ---------------------------------------------------------------- provider manifests

const manifestFile = join(dataDir, "manifests.json");
/** Manifests by provider account (PDA), as posted; each use re-checks it against the chain. */
const manifests = new Map<string, ProviderManifest>(existsSync(manifestFile) ? Object.entries(JSON.parse(readFileSync(manifestFile, "utf8")) as Record<string, ProviderManifest>) : []);

/** The endpoint to reach a provider at, or null when no manifest matching the chain is held for it. */
function endpointOf(p: ProviderView): string | null {
  const m = manifests.get(p.address.toBase58());
  return m && checkManifest(m, p).ok ? m.endpoints[0] : null;
}

async function addManifest(raw: string) {
  let m: ProviderManifest;
  try {
    m = JSON.parse(raw) as ProviderManifest;
  } catch {
    return err(400, "invalid_request_error", "body is not JSON");
  }
  let authority: PublicKey;
  try {
    authority = new PublicKey(m.provider);
  } catch {
    return err(400, "invalid_request_error", "manifest.provider is not a public key");
  }
  const p = await relayer.getProvider(authority);
  if (!p) return err(404, "provider_not_found", `no provider registered by ${m.provider}`);
  const check = checkManifest(m, p);
  if (!check.ok) return err(422, "manifest_rejected", check.reason ?? "manifest does not match the chain");
  manifests.set(p.address.toBase58(), m);
  writeFileSync(manifestFile, JSON.stringify(Object.fromEntries(manifests), null, 2));
  market = null;
  log(`manifest for ${p.name} accepted: ${m.endpoints.join(", ")}`);
  return { json: { provider: p.address.toBase58(), endpoints: m.endpoints } };
}

// ---------------------------------------------------------------- channel and provider state

interface ChannelState {
  channel: string;
  block: string;
  owner: string;
  provider: string;
  signer: PublicKey;
  /** Tokens served and metered on this channel, cumulative. */
  owed: bigint;
  /** Latest buyer-signed voucher. */
  voucher: Voucher | null;
  settledOnChain: bigint;
  /** Tokens recorded as missed here, reported or not. */
  missRecorded: bigint;
  pendingMiss: bigint;
  pendingEvidence: unknown[];
  receipts: number;
  /** Served usage no voucher covers yet (at most one request, since credit is one request deep). */
  unvouchered: { requestHash: string; billed: string; receipt: SignedReceipt }[];
  /** A voucher that can no longer settle: kept, alerted on, never counted as settled. */
  stranded: { cumulative: bigint; reason: string; at: number } | null;
}

const channels = new Map<string, ChannelState>();

function stateFor(c: ChannelView, b: BlockView): ChannelState {
  const key = c.address.toBase58();
  let s = channels.get(key);
  if (!s) {
    s = {
      channel: key,
      block: c.block.toBase58(),
      owner: c.owner.toBase58(),
      provider: b.provider.toBase58(),
      signer: c.signer,
      owed: c.settled,
      voucher: null,
      settledOnChain: c.settled,
      missRecorded: c.missed,
      pendingMiss: 0n,
      pendingEvidence: [],
      receipts: 0,
      unvouchered: [],
      stranded: null,
    };
    channels.set(key, s);
  }
  return s;
}

interface Health {
  provider: string;
  name: string;
  healthy: boolean;
  lastProbeAt: number;
  lastError: string | null;
  // Window since the last on-chain attestation.
  latencySum: number;
  latencyN: number;
  latencyMax: number;
  probesOk: number;
  probesTotal: number;
  spotPassed: number;
  spotFailed: number;
  evidence: unknown[];
  attested: { at: number; signature: string; probesOk: number; probesTotal: number; spotPassed: number; spotFailed: number }[];
}

const health = new Map<string, Health>();
function healthOf(p: ProviderView): Health {
  const key = p.address.toBase58();
  let h = health.get(key);
  if (!h) {
    h = { provider: key, name: p.name, healthy: true, lastProbeAt: 0, lastError: null, latencySum: 0, latencyN: 0, latencyMax: 0, probesOk: 0, probesTotal: 0, spotPassed: 0, spotFailed: 0, evidence: [], attested: [] };
    health.set(key, h);
  }
  return h;
}

const totals = {
  requests: 0,
  served: 0,
  tokensServed: 0n,
  failovers: 0,
  misses: 0,
  missTokens: 0n,
  /** Misses over the per-channel hourly cap: kept as evidence, not refunded. */
  missesCapped: 0,
  /** Provider 4xx on validated requests, waiting for verifier replay. */
  heldForReplay: 0,
  /** Requests refused before routing: bad auth, replays, invalid against the manifest. */
  unauthorized: 0,
  replays: 0,
  invalid: 0,
  /** Requests turned away because their channel already had one in flight. */
  busy: 0,
  /** Most provider calls ever running at once on one channel; 1 while the in-flight lock holds. */
  peakChannelConcurrency: 0,
  tokenFlags: 0,
  vouchersSettled: 0,
  settleTxs: 0,
  attestTxs: 0,
  rejectedVouchers: 0,
};
const recentReceipts: { at: number; channel: string; block: string; provider: string; receipt: SignedReceipt }[] = [];

const locks = new InflightLocks();
const running = new Map<string, number>();
const nonces = new NonceCache(2 * REQUEST_AUTH_MAX_SKEW_SECS * 1000);
const meter = new Meter();
const completions = new CompletionStats();
const missLimiter = new MissLimiter();
const throughput = new ThroughputTracker();

// ---------------------------------------------------------------- vouchers

async function ingestVouchers(vs: Voucher[]): Promise<{ accepted: number; rejected: { channel: string; reason: string }[] }> {
  const rejected: { channel: string; reason: string }[] = [];
  let accepted = 0;
  for (const v of vs) {
    let s = channels.get(v.channel);
    if (!s) {
      const c = await relayer.getChannelAt(new PublicKey(v.channel));
      const b = c && (await relayer.getBlock(c.block));
      if (!c || !b) {
        rejected.push({ channel: v.channel, reason: "unknown channel" });
        continue;
      }
      s = stateFor(c, b);
    }
    if (!verifyVoucher(v, s.signer)) {
      rejected.push({ channel: v.channel, reason: "bad signature" });
      continue;
    }
    const exp = voucherExpiry(v);
    if (exp !== 0n && exp <= BigInt(Math.floor(Date.now() / 1000))) {
      rejected.push({ channel: v.channel, reason: "voucher expired" });
      continue;
    }
    const cum = BigInt(v.cumulative);
    if (cum > s.owed) {
      rejected.push({ channel: v.channel, reason: `voucher for ${cum} exceeds metered usage ${s.owed}` });
      continue;
    }
    if (cum > BigInt(s.voucher?.cumulative ?? "0")) {
      s.voucher = v;
      accepted++;
    }
    if (cum >= s.owed) s.unvouchered = [];
  }
  totals.rejectedVouchers += rejected.length;
  return { accepted, rejected };
}

function parseVoucherHeader(h: string | string[] | undefined): Voucher[] {
  if (!h || Array.isArray(h)) return [];
  try {
    const v = JSON.parse(h) as Voucher[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- authentication

type Headers = IncomingMessage["headers"];
type AuthOk = { ok: true; owner: PublicKey; signer: PublicKey; pinned: string | null };
type AuthFail = { ok: false; status: number; json: unknown };

const err = (status: number, type: string, message: string, extra: Record<string, unknown> = {}) => ({ status, json: { error: { message, type, ...extra } } });

/**
 * A request that spends must be signed by a channel's voucher signer (x-cusp-auth), fresh, and not replayed. API
 * keys bound to accounts (G-18, M3) will plug in here; until then a bearer key is answered with how to sign.
 */
function authenticate(headers: Headers, method: string, path: string, body: string): AuthOk | AuthFail {
  const buyerHeader = headers[HEADERS.buyer];
  const authHeader = headers[HEADERS.auth];
  const pinned = typeof headers[HEADERS.channel] === "string" ? (headers[HEADERS.channel] as string) : null;
  if (typeof authHeader !== "string") {
    totals.unauthorized++;
    const bearer = typeof headers.authorization === "string" && /^bearer\s+\S/i.test(headers.authorization);
    const how = `sign each request with your channel's session key in ${HEADERS.auth} (the SDK's CuspGatewaySession does this)`;
    return {
      ok: false,
      ...err(401, bearer ? "cusp_api_keys_not_issued" : "cusp_auth_required", bearer ? `this gateway issues no API keys yet; ${how}` : `unauthenticated request: ${how}`),
    };
  }
  if (typeof buyerHeader !== "string") {
    totals.unauthorized++;
    return { ok: false, ...err(401, "cusp_buyer_required", `send ${HEADERS.buyer}: the base58 owner of your CUSP channels`) };
  }
  let owner: PublicKey;
  try {
    owner = new PublicKey(buyerHeader);
  } catch {
    totals.unauthorized++;
    return { ok: false, ...err(401, "cusp_auth_failed", `${HEADERS.buyer} is not a public key`) };
  }
  const v = verifyRequestAuth(authHeader, { method, path, owner: owner.toBase58(), channel: pinned, body });
  if (!v.ok) {
    totals.unauthorized++;
    return { ok: false, ...err(401, "cusp_auth_failed", v.reason) };
  }
  if (!nonces.claim(v.signer.toBase58(), v.nonce)) {
    totals.unauthorized++;
    totals.replays++;
    return { ok: false, ...err(401, "cusp_auth_failed", "request nonce already used: this is a replay") };
  }
  return { ok: true, owner, signer: v.signer, pinned };
}

/** The owner's channels whose voucher signer is the authenticated key: the only channels this request may spend. */
async function channelsFor(a: AuthOk): Promise<ChannelView[]> {
  return (await relayer.listChannels({ owner: a.owner })).filter((c) => c.signer.equals(a.signer));
}

// ---------------------------------------------------------------- chat completions

async function chat(headers: Headers, raw: string, path: string): Promise<Reply> {
  totals.requests++;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return err(400, "invalid_request_error", "body is not JSON");
  }
  // No CUSP account (no signed request, no buyer, no bearer key): the spot front door, when on, answers with a 402.
  const paying = headers.authorization === undefined || /^payment\s/i.test(String(headers.authorization));
  if (frontDoor && paying && headers[HEADERS.auth] === undefined && headers[HEADERS.buyer] === undefined) return frontDoor.handle(headers, raw, path);
  const auth = authenticate(headers, "POST", path, raw);
  if (!auth.ok) return auth;
  await ingestVouchers(parseVoucherHeader(headers[HEADERS.vouchers]));

  const modelId = (parsed as { model?: unknown })?.model;
  if (typeof modelId !== "string") return err(400, "invalid_request_error", "model is required");
  const mk = await getMarket();
  const model = mk.models.get(modelId);
  if (!model) return err(404, "model_not_found", `model ${modelId} is not registered on CUSP`);
  const manifest = manifestFor(model.modelId);
  const valid = validateChat(parsed, manifest);
  if (!valid.ok) {
    totals.invalid++;
    return err(400, "invalid_request_error", valid.message, valid.param ? { param: valid.param } : {});
  }
  if (realMoney && !manifest.tokenizer) return err(503, "cusp_model_not_metered", `the gateway has no tokenizer for ${model.modelId}, so it cannot meter it independently`);
  const body = valid.body;
  const owned = await channelsFor(auth);
  if (owned.length === 0) {
    totals.unauthorized++;
    return err(401, "cusp_auth_failed", `the signing key holds no channel of ${auth.owner.toBase58()}`);
  }
  const need = BigInt(valid.promptTokens + valid.maxTokens);

  type Cand = { c: ChannelView; b: BlockView; p: ProviderView; endpoint: string; s: ChannelState; remaining: bigint; healthy: boolean };
  const remainingOf = (c: ChannelView, s: ChannelState) => c.deposited - (s.missRecorded > c.missed ? s.missRecorded : c.missed) - s.owed;
  /** Why a channel cannot take this request right now; re-checked with no await before the lock is taken. */
  const blocked = (c: ChannelView, b: BlockView, s: ChannelState, endpoint: string | null): string | null =>
    !inWindow(b, mk)
      ? "outside the delivery window"
      : !endpoint
        ? "the gateway holds no manifest for this provider that matches the chain"
        : c.closeRequestedAt > 0
          ? "channel is closing"
          : s.owed > BigInt(s.voucher?.cumulative ?? "0") && s.owed > s.settledOnChain
            ? `unpaid usage: ${s.owed - BigInt(s.voucher?.cumulative ?? "0")} tokens need a voucher`
            : remainingOf(c, s) < need
              ? `${remainingOf(c, s)} tokens left, request needs up to ${need}`
              : null;
  const cands: Cand[] = [];
  const skipped: { channel: string; reason: string }[] = [];
  for (const c of owned) {
    const b = mk.blocks.get(c.block.toBase58()) ?? (await relayer.getBlock(c.block));
    if (!b || !b.model.equals(model.address)) continue;
    if (auth.pinned && c.address.toBase58() !== auth.pinned) continue;
    const p = mk.providers.get(b.provider.toBase58());
    if (!p) continue;
    const s = stateFor(c, b);
    const endpoint = endpointOf(p);
    const reason = blocked(c, b, s, endpoint);
    if (reason) skipped.push({ channel: s.channel, reason });
    else cands.push({ c, b, p, endpoint: endpoint!, s, remaining: remainingOf(c, s), healthy: healthOf(p).healthy });
  }
  if (cands.length === 0) {
    return err(402, "cusp_no_claims", `no channel can pay for ${body.model}: hold claims on a live block of this model and open a channel`, { skipped });
  }
  cands.sort((x, y) => Number(y.healthy) - Number(x.healthy) || y.p.scoreBps - x.p.scoreBps || (y.remaining > x.remaining ? 1 : -1));

  const misses: { provider: string; channel: string; tokens: string; reason: string; kind: OutcomeKind; miss: boolean }[] = [];
  const rh = requestHash(body);
  const forwarded = JSON.stringify(body);
  const timeoutMs = generationTimeoutMs(valid.promptTokens, valid.maxTokens, manifest);
  let busy = 0;
  let rejected: { status: number; text: string } | null = null;
  for (const k of cands) {
    // Re-check and lock with no await in between: one request in flight per channel, credit one request deep.
    const late = blocked(k.c, k.b, k.s, k.endpoint);
    if (late) {
      skipped.push({ channel: k.s.channel, reason: late });
      continue;
    }
    if (!locks.tryAcquire(k.s.channel)) {
      busy++;
      skipped.push({ channel: k.s.channel, reason: "a request is already in flight on this channel" });
      continue;
    }
    k.remaining = remainingOf(k.c, k.s);
    try {
      const done = await tryProvider(k, { body, forwarded, rh, timeoutMs, promptTokens: valid.promptTokens, maxTokens: valid.maxTokens, modelWeights: model.weightsHash, manifest });
      if ("served" in done) {
        const { signed, completion, metering } = done.served;
        const { cusp_receipt: _r, ...rest } = completion;
        const out = {
          ...rest,
          cusp: {
            receipt: signed,
            channel: k.s.channel,
            owed: k.s.owed.toString(),
            provider: k.s.provider,
            providerName: k.p.name,
            stub: body.model.startsWith("cusp-stub/"),
            verification: outputVerification(body.model),
            metering,
            misses,
          },
        };
        return {
          headers: { [HEADERS.receipt]: Buffer.from(JSON.stringify(signed)).toString("base64"), [HEADERS.paidChannel]: k.s.channel, [HEADERS.owed]: k.s.owed.toString() },
          json: out,
        };
      }
      misses.push({ provider: k.p.name, channel: k.s.channel, tokens: done.failed.tokens.toString(), reason: done.failed.reason, kind: done.failed.kind, miss: done.failed.miss });
      if (done.failed.kind === "provider_rejected") rejected = { status: done.failed.status ?? 400, text: done.failed.reason };
      totals.failovers++;
    } finally {
      locks.release(k.s.channel);
    }
  }
  if (misses.length === 0 && busy > 0) {
    totals.busy++;
    return { ...err(429, "cusp_channel_busy", "a request is already in flight on your channel; self-custody channels serve one request at a time", { skipped }), headers: { "retry-after": "1" } };
  }
  if (rejected && misses.every((m) => m.kind === "provider_rejected" || !m.miss)) {
    return err(rejected.status, "cusp_provider_rejected", `the provider rejected this request (${rejected.text}); it is held for verifier replay and is not recorded as a miss`, { misses });
  }
  if (misses.length === 0) return err(402, "cusp_no_claims", `no channel can pay for ${body.model} right now`, { skipped });
  return err(502, "cusp_provider_unavailable", "every provider holding your claims failed to serve; misses are recorded and refunded with a penalty at settlement", { misses });
}

interface TryInput {
  body: { model: string; messages: { role: string; content: string }[] };
  forwarded: string;
  rh: string;
  timeoutMs: number;
  promptTokens: number;
  maxTokens: number;
  modelWeights: string;
  manifest: ReturnType<typeof manifestFor>;
}
type Served = { signed: SignedReceipt; completion: Record<string, unknown> & { choices?: { message: { content: string } }[] }; metering: { provider: string; gateway: string | null; billed: string; flagged: boolean } };
type Failed = { kind: OutcomeKind; reason: string; tokens: bigint; miss: boolean; status?: number };

/** One attempt on one provider. Providers see the normalized request and an opaque id: no buyer, block or channel. */
async function tryProvider(k: { p: ProviderView; endpoint: string; s: ChannelState; b: BlockView; remaining: bigint }, t: TryInput): Promise<{ served: Served } | { failed: Failed }> {
  const started = Date.now();
  const h = healthOf(k.p);
  let kind: OutcomeKind | null = null;
  let reason = "";
  let status: number | undefined;
  let completion: Served["completion"] = {};
  let signed: SignedReceipt | undefined;
  const now = (running.get(k.s.channel) ?? 0) + 1;
  running.set(k.s.channel, now);
  totals.peakChannelConcurrency = Math.max(totals.peakChannelConcurrency, now);
  try {
    const r = await fetchWithTimeout(
      `${k.endpoint}/v1/chat/completions`,
      { method: "POST", headers: { "content-type": "application/json", "x-cusp-request-id": randomBytes(12).toString("hex") }, body: t.forwarded },
      t.timeoutMs,
    );
    const text = await r.text();
    if (!r.ok) {
      status = r.status;
      kind = kindForStatus(r.status, throughput.withinFloor(k.s.block, k.b.minTpm));
      reason = `provider returned ${r.status}: ${text.slice(0, 160)}`;
    } else {
      try {
        completion = JSON.parse(text);
        signed = completion.cusp_receipt as SignedReceipt | undefined;
      } catch {
        signed = undefined;
      }
      if (!signed) {
        kind = "receipt_invalid";
        reason = "no receipt";
      }
    }
  } catch (e) {
    const aborted = (e as Error).name === "AbortError";
    kind = aborted ? "timeout" : "unreachable";
    reason = aborted ? `no answer within ${t.timeoutMs} ms` : `provider unreachable: ${(e as Error).message}`;
  } finally {
    running.set(k.s.channel, (running.get(k.s.channel) ?? 1) - 1);
  }
  const latency = Date.now() - started;
  const content = completion.choices?.[0]?.message.content ?? "";
  if (!kind && signed) {
    const check = verifyReceipt(signed, { receiptSigners: k.p.receiptSigners, weightsHash: t.modelWeights, model: t.body.model, requestHash: t.rh, responseText: content });
    if (signed.receipt.provider !== k.s.provider) check.checks.push({ name: "provider", ok: false });
    if (!check.checks.every((c) => c.ok)) {
      kind = "receipt_invalid";
      reason = `receipt rejected: ${check.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`;
    }
  }

  if (kind || !signed) {
    const cls = classifyFailure(kind ?? "receipt_invalid");
    let tokens = 0n;
    let counted = false;
    if (cls.uptimeFailure) {
      h.probesTotal++;
      h.healthy = false;
      h.lastError = reason;
    }
    if (cls.miss) {
      tokens = missTokens(t.promptTokens, t.maxTokens, completions.p50(t.body.model, t.manifest.p50CompletionTokens), k.remaining);
      counted = missLimiter.allow(k.s.channel);
    }
    const evidence = { at: Date.now(), kind: cls.miss ? "miss" : cls.kind, outcome: cls.kind, channel: k.s.channel, block: k.s.block, provider: k.s.provider, tokens: tokens.toString(), requestHash: t.rh, reason, counted, replay: cls.heldForReplay ? "pending" : undefined };
    if (cls.miss && counted) {
      k.s.missRecorded += tokens;
      k.s.pendingMiss += tokens;
      k.s.pendingEvidence.push(evidence);
      totals.misses++;
      totals.missTokens += tokens;
      record("misses.jsonl", evidence);
      log(`miss: ${k.p.name} on ${k.s.channel.slice(0, 8)}… (${tokens} tokens, ${cls.kind}): ${reason}`);
    } else if (cls.miss) {
      totals.missesCapped++;
      record("misses.jsonl", evidence);
      log(`miss over the hourly cap on ${k.s.channel.slice(0, 8)}…, kept as evidence only: ${reason}`);
    } else if (cls.heldForReplay) {
      totals.heldForReplay++;
      record("held-for-replay.jsonl", evidence);
      log(`${k.p.name} rejected a validated request (${reason}); held for verifier replay, no miss`);
    } else {
      if (cls.attestation) h.evidence.push(evidence);
      record("provider-events.jsonl", evidence);
      log(`${k.p.name}: ${cls.kind}, no miss: ${reason}`);
    }
    return { failed: { kind: cls.kind, reason, tokens: cls.miss && counted ? tokens : 0n, miss: cls.miss && counted, status } };
  }

  // Served. Meter with the model's tokenizer and bill the lower count.
  const tk = t.manifest.tokenizer;
  const gatewayTotal = tk ? tk.prompt(t.body.messages) + tk.completion(content) : null;
  const m = meter.meter(k.s.provider, signed.receipt.totalTokens, gatewayTotal);
  if (m.flagged) {
    totals.tokenFlags++;
    const ev = { at: Date.now(), kind: "token_deviation", provider: k.s.provider, channel: k.s.channel, requestHash: t.rh, providerTotal: m.providerTotal, gatewayTotal: m.gatewayTotal, deviation: m.deviation, baseline: m.baseline };
    h.evidence.push(ev);
    record("token-flags.jsonl", ev);
    alert({ kind: "token_deviation", provider: k.s.provider, channel: k.s.channel, detail: `${k.p.name} reported ${m.providerTotal} tokens, the gateway counts ${m.gatewayTotal}; billed ${m.billed}` });
  }
  const billed = BigInt(m.billed);
  h.healthy = true;
  h.probesTotal++;
  h.probesOk++;
  h.latencySum += latency;
  h.latencyN++;
  h.latencyMax = Math.max(h.latencyMax, latency);
  k.s.owed += billed;
  k.s.receipts++;
  k.s.unvouchered.push({ requestHash: t.rh, billed: billed.toString(), receipt: signed });
  completions.add(t.body.model, signed.receipt.completionTokens);
  throughput.add(k.s.block, m.billed);
  totals.served++;
  totals.tokensServed += billed;
  recentReceipts.push({ at: Date.now(), channel: k.s.channel, block: k.s.block, provider: k.s.provider, receipt: signed });
  if (recentReceipts.length > 500) recentReceipts.shift();
  record("receipts.jsonl", { ...signed, metering: m });
  return { served: { signed, completion, metering: { provider: String(m.providerTotal), gateway: m.gatewayTotal === null ? null : String(m.gatewayTotal), billed: String(m.billed), flagged: m.flagged } } };
}

/** The latest voucher the gateway holds for a channel, and usage it does not cover: lets a restarted buyer resume. */
async function voucherState(headers: Headers, url: URL): Promise<Reply> {
  const channel = url.searchParams.get("channel") ?? "";
  if (headers[HEADERS.channel] !== channel) return err(400, "invalid_request_error", `pin the channel in ${HEADERS.channel} as well as in the query`);
  const auth = authenticate(headers, "GET", url.pathname, "");
  if (!auth.ok) return auth;
  const c = (await channelsFor(auth)).find((x) => x.address.toBase58() === channel);
  if (!c) return err(401, "cusp_auth_failed", "the signing key is not this channel's signer");
  const b = await relayer.getBlock(c.block);
  if (!b) return err(404, "not_found", "unknown block");
  const s = stateFor(c, b);
  return { json: { channel, voucher: s.voucher, owed: s.owed.toString(), pending: s.unvouchered } };
}

// ---------------------------------------------------------------- settlement

/** Run jobs one at a time: a caller that arrives mid-run waits for it, then gets a full pass of its own. */
function serialized<A extends unknown[], R>(job: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  let tail: Promise<unknown> = Promise.resolve();
  return (...args: A) => {
    const run = tail.then(() => job(...args));
    tail = run.catch(() => undefined);
    return run;
  };
}

/** A voucher that cannot settle now: stop retrying it until a newer one arrives, alert, never mark it settled. */
function strand(s: ChannelState, v: Voucher, reason: string) {
  const unsettled = BigInt(v.cumulative) - s.settledOnChain;
  s.stranded = { cumulative: BigInt(v.cumulative), reason, at: Date.now() };
  alert({ kind: "voucher_past_grace", channel: v.channel, provider: s.provider, detail: `voucher for ${v.cumulative} tokens (${unsettled} unsettled) can no longer settle: ${reason}` });
}

const settleNow = serialized(settlePass);
async function settlePass(): Promise<{ vouchers: string[]; misses: string[]; errors: string[] }> {
  const out = { vouchers: [] as string[], misses: [] as string[], errors: [] as string[] };
  try {
    const due: Voucher[] = [];
    const cfg = await getConfig();
    const now = await relayer.chainTime();
    for (const s of channels.values()) {
      if (s.voucher && BigInt(s.voucher.cumulative) > s.settledOnChain) {
        if (s.stranded && s.stranded.cumulative >= BigInt(s.voucher.cumulative)) continue;
        const c = await relayer.getChannelAt(new PublicKey(s.channel));
        if (!c) continue;
        s.settledOnChain = c.pendingCumulative;
        if (BigInt(s.voucher.cumulative) > c.pendingCumulative) {
          due.push(s.voucher);
          const b = await relayer.getBlock(c.block);
          if (b && b.windowEnd > 0 && graceStatus({ windowEnd: b.windowEnd, settleGraceSecs: cfg.settleGraceSecs }, now) === "near_end") {
            alert({ kind: "voucher_near_grace", channel: s.channel, detail: `voucher for ${s.voucher.cumulative} tokens is unsettled and the grace period ends at ${b.windowEnd + cfg.settleGraceSecs}` }, `near:${s.channel}:${s.voucher.cumulative}`);
          }
        }
      }
    }
    // One voucher per channel covers every request since the last one. Vouchers of one block settle together with
    // settle_batch, which skips an entry that can no longer settle; if a whole batch fails, each voucher is retried
    // on its own so a failure stays on its own channel.
    const byBlock = new Map<string, Voucher[]>();
    for (const v of due) {
      const blk = channels.get(v.channel)!.block;
      byBlock.set(blk, [...(byBlock.get(blk) ?? []), v]);
    }
    for (const group of byBlock.values()) {
      try {
        const txs = await relayer.settleBatch(group);
        totals.settleTxs += txs.length;
        out.vouchers.push(...txs.map((t) => t.signature));
        for (const v of group) {
          const s = channels.get(v.channel)!;
          const c = await relayer.getChannelAt(new PublicKey(v.channel));
          // A managed channel's settlement waits out its lock, so count what the program accepted, pending or not.
          const accepted = c ? c.pendingCumulative : BigInt(v.cumulative);
          if (accepted >= BigInt(v.cumulative)) {
            totals.vouchersSettled++;
            s.settledOnChain = BigInt(v.cumulative);
            log(`settled voucher ${v.channel.slice(0, 8)}… cumulative ${v.cumulative} tokens`);
          } else {
            // Skipped on chain (see the VoucherSkipped event): never record it as settled. It is retried once a newer
            // voucher arrives on the channel; until then an operator must hear about it.
            s.settledOnChain = accepted;
            strand(s, v, "VoucherSkipped");
          }
        }
        continue;
      } catch (e) {
        log(`settle_batch failed (${(e as Error).message}); settling one by one`);
      }
      for (const v of group) {
        const s = channels.get(v.channel)!;
        try {
          const [tx] = await relayer.settleVouchers([v]);
          s.settledOnChain = BigInt(v.cumulative);
          totals.vouchersSettled++;
          totals.settleTxs++;
          out.vouchers.push(tx.signature);
          log(`settled voucher ${v.channel.slice(0, 8)}… cumulative ${v.cumulative} tokens`);
        } catch (e) {
          const code = (e as { code?: string }).code;
          out.errors.push(`settle ${v.channel}: ${(e as Error).message}`);
          log(`settle failed on ${v.channel.slice(0, 8)}…: ${(e as Error).message}`);
          // Past the grace period, or once expired, the voucher can never settle. Stop retrying it, but never record
          // it as settled: the provider lost this payment, and an operator must hear about it.
          if (code === "GraceOver" || code === "WrongBlockState" || code === "VoucherExpired") strand(s, v, code);
        }
      }
    }
    for (const s of channels.values()) {
      if (s.pendingMiss === 0n) continue;
      const tokens = s.pendingMiss;
      const evidence = sha256Hex(canonicalJson(s.pendingEvidence));
      try {
        const r = await attestor.reportMiss({ block: new PublicKey(s.block), channel: new PublicKey(s.channel), tokens, evidence });
        s.pendingMiss -= tokens;
        s.pendingEvidence = [];
        out.misses.push(r.signature);
        log(`reported ${tokens} missed tokens on ${s.channel.slice(0, 8)}… (evidence ${evidence.slice(0, 12)}…)`);
      } catch (e) {
        out.errors.push(`report_miss: ${(e as Error).message}`);
        log(`report_miss failed: ${(e as Error).message}`);
        const code = (e as { code?: string }).code;
        if (code === "GraceOver" || code === "WrongBlockState") {
          alert({ kind: "miss_past_grace", channel: s.channel, provider: s.provider, detail: `${tokens} missed tokens could not be reported: ${code}` });
          record("unreported-misses.jsonl", { at: Date.now(), channel: s.channel, tokens: tokens.toString(), evidence: s.pendingEvidence, code });
          s.pendingMiss = 0n;
          s.pendingEvidence = [];
        }
      }
    }
  } catch (e) {
    out.errors.push((e as Error).message);
  }
  return out;
}

// ---------------------------------------------------------------- verification service

const attestRound = serialized(attestPass);
async function attestPass(submit: boolean): Promise<string[]> {
  const sigs: string[] = [];
  try {
    const mk = await getMarket(0);
    for (const p of mk.providers.values()) {
      const h = healthOf(p);
      const live = [...mk.blocks.values()].filter((b) => b.provider.equals(p.address) && (b.state === "cleared" || b.state === "bidding"));
      const endpoint = endpointOf(p);
      // No manifest that matches the chain: the gateway cannot reach this provider, so it neither probes nor attests.
      if (!endpoint) continue;
      // Uptime probe.
      const t0 = Date.now();
      let ok = false;
      try {
        ok = (await fetchWithTimeout(`${endpoint}/health`, {}, 2_000)).ok;
      } catch {
        ok = false;
      }
      h.probesTotal++;
      h.lastProbeAt = Date.now();
      if (ok) {
        h.probesOk++;
        h.latencySum += Date.now() - t0;
        h.latencyN++;
      }
      h.healthy = ok;
      // Spot check against the reference output, for models the verifier can run (the stub family).
      const modelIds = stubSpotChecks
        ? [...new Set(live.map((b) => mk.modelsByAddress.get(b.model.toBase58())).filter((m): m is ModelView => !!m && m.modelId.startsWith("cusp-stub/")))]
        : [];
      if (ok && modelIds.length) {
        const m = modelIds[Math.floor(Math.random() * modelIds.length)];
        const req = { model: m.modelId, messages: [{ role: "user", content: `CUSP spot check ${Date.now()} ${Math.random().toString(36).slice(2)}` }], max_tokens: 24, temperature: 0, seed: 7 };
        const reference = stubComplete(m.weightsHash, req).content;
        try {
          const s0 = Date.now();
          const r = await fetchWithTimeout(`${endpoint}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) }, 10_000);
          const j = (await r.json()) as { choices: { message: { content: string } }[]; cusp_receipt?: SignedReceipt };
          const content = j.choices?.[0]?.message.content ?? "";
          const receiptOk = !!j.cusp_receipt && verifyReceipt(j.cusp_receipt, { receiptSigners: p.receiptSigners, weightsHash: m.weightsHash }).ok;
          const pass = r.ok && receiptOk && content === reference;
          const lat = Date.now() - s0;
          h.latencySum += lat;
          h.latencyN++;
          h.latencyMax = Math.max(h.latencyMax, lat);
          if (pass) h.spotPassed++;
          else h.spotFailed++;
          h.evidence.push({ at: Date.now(), kind: "spot", provider: h.provider, model: m.modelId, pass, requestHash: requestHash(req), expected: responseHash(reference), got: responseHash(content) });
          if (!pass) log(`spot check FAILED for ${p.name} on ${m.modelId}: output does not match the reference weights`);
        } catch (e) {
          h.spotFailed++;
          h.evidence.push({ at: Date.now(), kind: "spot", provider: h.provider, model: m.modelId, pass: false, error: (e as Error).message });
        }
      }
      h.evidence.push({ at: Date.now(), kind: "probe", provider: h.provider, ok });
      if (submit && h.probesTotal > 0) {
        const evidence = sha256Hex(canonicalJson(h.evidence));
        for (const e of h.evidence) record("attestations.jsonl", e);
        try {
          const r = await attestor.attestProvider({
            provider: p.address,
            latencyMsSum: BigInt(h.latencySum),
            latencySamples: h.latencyN,
            latencyMsMax: h.latencyMax,
            probesOk: h.probesOk,
            probesTotal: h.probesTotal,
            spotPassed: h.spotPassed,
            spotFailed: h.spotFailed,
            evidence,
          });
          sigs.push(r.signature);
          totals.attestTxs++;
          h.attested.push({ at: Date.now(), signature: r.signature, probesOk: h.probesOk, probesTotal: h.probesTotal, spotPassed: h.spotPassed, spotFailed: h.spotFailed });
          if (h.attested.length > 50) h.attested.shift();
          Object.assign(h, { latencySum: 0, latencyN: 0, latencyMax: 0, probesOk: 0, probesTotal: 0, spotPassed: 0, spotFailed: 0, evidence: [] });
        } catch (e) {
          log(`attest failed for ${p.name}: ${(e as Error).message}`);
        }
      }
    }
  } catch (e) {
    log(`attest round: ${(e as Error).message}`);
  }
  return sigs;
}

// ---------------------------------------------------------------- read API for apps

async function marketSnapshot() {
  const mk = await getMarket();
  const [listings, curve, config] = await Promise.all([relayer.listListings(), relayer.getCurve(), relayer.getConfig()]);
  const blocks = await Promise.all([...mk.blocks.values()].map(async (b) => ({ ...b, phase: await relayer.blockPhase(b, mk.now), modelId: mk.modelsByAddress.get(b.model.toBase58())?.modelId })));
  return {
    now: mk.now,
    config,
    models: [...mk.models.values()],
    providers: [...mk.providers.values()].map((p) => ({ ...p, endpoint: endpointOf(p), healthy: health.get(p.address.toBase58())?.healthy ?? null })),
    blocks,
    listings,
    curve,
  };
}

async function models() {
  const mk = await getMarket();
  return {
    object: "list",
    data: [...mk.models.values()].map((m) => {
      const live = [...mk.blocks.values()].filter((b) => b.model.equals(m.address) && inWindow(b, mk));
      const byProvider = new Map<string, string[]>();
      for (const b of live) byProvider.set(b.provider.toBase58(), [...(byProvider.get(b.provider.toBase58()) ?? []), b.address.toBase58()]);
      return {
        id: m.modelId,
        object: "model",
        created: m.registeredAt,
        owned_by: m.developer.toBase58(),
        cusp: {
          model: m.address.toBase58(),
          weightsHash: m.weightsHash,
          developer: m.developer.toBase58(),
          devShareBps: m.devShareBps,
          stub: m.modelId.startsWith("cusp-stub/"),
          verification: outputVerification(m.modelId),
          providers: [...byProvider.entries()].map(([prov, blocks]) => {
            const p = mk.providers.get(prov)!;
            return { provider: prov, name: p.name, scoreBps: p.scoreBps, healthy: health.get(prov)?.healthy ?? true, blocks };
          }),
        },
      };
    }),
  };
}

function status() {
  return {
    cluster: cluster.name,
    rpc,
    programId: relayer.programId.toBase58(),
    relayer: relayer.walletKey.toBase58(),
    attestor: attestor.walletKey.toBase58(),
    realMoney,
    totals,
    alerts,
    channels: [...channels.values()].map((s) => ({ ...s, signer: s.signer.toBase58(), pendingEvidence: s.pendingEvidence.length, unvouchered: s.unvouchered.length })),
    providers: [...health.values()].map((h) => ({ ...h, evidence: h.evidence.length })),
  };
}

// Refuse to run against a config that settles in the wrong mint for this cluster; warn when the protocol is paused.
try {
  const c = await relayer.getConfig();
  if (cluster.usdcMint && !c.usdcMint.equals(cluster.usdcMint)) {
    console.error(`[gateway] config settles in ${c.usdcMint.toBase58()}, not ${cluster.name} USDC ${cluster.usdcMint.toBase58()}`);
    process.exit(1);
  }
  if (c.frozen) log(`the protocol is FROZEN until ${new Date(c.frozenUntil * 1000).toISOString()}: nothing settles until it lifts`);
  else if (c.paused) log(`the protocol is PAUSED until ${new Date(c.pauseExpiresAt * 1000).toISOString()}: only channels with a close pending settle`);
} catch {
  log(`no CUSP config on ${cluster.name} yet (program ${relayer.programId.toBase58()})`);
}

await serve(
  port,
  "127.0.0.1",
  {
    "GET /health": () => ({ json: { ok: true, reads: indexer ? { source: "indexer", indexer: indexerUrl, calls: indexer.calls, getProgramAccounts: forbidGpa ? "forbidden" : "allowed" } : { source: "rpc" } } }),
    "GET /v1/models": async () => ({ json: await models() }),
    "POST /v1/chat/completions": async (req, body, url) => chat(req.headers, body, url.pathname),
    "POST /cusp/manifests": async (_req, body) => addManifest(body),
    "GET /cusp/manifests": () => ({ json: Object.fromEntries(manifests) }),
    "GET /cusp/agent-registry": () => ({ json: loadReadings(agentRegistryFile) }),
    "GET /cusp/voucher": async (req, _b, url) => voucherState(req.headers, url),
    "POST /cusp/vouchers": async (_req, body) => ({ json: await ingestVouchers(((JSON.parse(body) as { vouchers?: Voucher[] }).vouchers ?? []) as Voucher[]) }),
    // Manual triggers spend the relayer's and attestor's SOL on demand, so they exist only on localnet, where the e2e
    // and the local stack use them to skip waiting for the timers.
    ...(cluster.name === "localnet"
      ? {
          "POST /cusp/settle": async () => ({ json: await settleNow() }),
          "POST /cusp/attest": async () => ({ json: { signatures: await attestRound(true) } }),
        }
      : {}),
    "GET /cusp/status": () => ({ json: status() }),
    "GET /cusp/market": async () => ({ json: await marketSnapshot() }),
    "GET /cusp/receipts": (_req, _b, url) => {
      const ch = url.searchParams.get("channel");
      return { json: recentReceipts.filter((r) => !ch || r.channel === ch).slice(-100) };
    },
  },
  "gateway",
);

let rounds = 0;
/** A timer that skips its tick while its previous run is still going, so slow passes never pile up. */
function every(ms: number, name: string, job: () => Promise<unknown>) {
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    job()
      .catch((e) => log(`${name}: ${(e as Error).message}`))
      .finally(() => (busy = false));
  }, ms);
}
every(settleMs, "settle loop", () => settleNow());
every(attestMs, "attest loop", () => attestRound(++rounds % 2 === 0));
log(`OpenAI-compatible endpoint on http://127.0.0.1:${port}/v1 (${cluster.name}, rpc ${rpc}${realMoney ? ", REAL MONEY floors enforced" : ""}); relayer ${relayer.walletKey.toBase58().slice(0, 8)}…, attestor ${attestor.walletKey.toBase58().slice(0, 8)}…`);
