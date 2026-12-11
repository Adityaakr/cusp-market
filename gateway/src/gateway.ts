/**
 * CUSP gateway: one OpenAI-compatible endpoint in front of every bonded provider.
 *
 * - Routes each request to the best provider the buyer holds claims on (health, then CUSP Score, then balance),
 *   failing over to the next when a provider does not serve.
 * - Checks the buyer's channel balance and that every earlier request is covered by a buyer-signed voucher
 *   (credit is one request deep).
 * - Reaches each provider through its off-chain manifest (POST /cusp/manifests), used only while its hash matches
 *   the provider's `manifest_hash` on chain and every key in it is registered there.
 * - Verifies the provider-signed receipt against the chain (registered receipt keys, reference weights) and the
 *   request and response, meters the tokens it records, and returns it to the buyer as proof of which model served.
 * - Settles the latest vouchers on chain with `settle_batch`, grouped by block (burning claims, releasing escrow to
 *   providers); a voucher that can no longer settle is skipped on chain instead of failing the batch.
 * - Runs the verification service: health probes, latency, spot checks against reference outputs, and reports
 *   missed deliveries. These are the on-chain CUSP Score inputs.
 *
 *   tsx src/gateway.ts --port 18080 --relayer relayer.json --attestor attestor.json --data ./.local
 *     [--cluster localnet|mainnet-beta] [--rpc <url>] [--program-id <pubkey>]
 *
 * The cluster defaults to localnet. On any other cluster the gateway checks that the on-chain config settles in that
 * cluster's USDC, does not run the stub-model spot checks (they only make sense against local stub models) and does
 * not offer the manual POST /cusp/settle and /cusp/attest triggers.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  blockClock,
  canonicalJson,
  checkManifest,
  clusterConfig,
  Connection,
  createCuspClient,
  HEADERS,
  keypairWallet,
  PublicKey,
  requestHash,
  responseHash,
  sha256Hex,
  verifyReceipt,
  verifyVoucher,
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
import { loadKeypair } from "@cusp/sdk/node";

import { fetchWithTimeout, flags, jsonSafe, need, serve } from "./shared/http";
import { promptTokens, STUB_DEFAULT_TOKENS, stubComplete } from "./shared/stub-llm";

const f = flags();
const port = Number(f.port ?? process.env.GATEWAY_PORT ?? 18080);
const cluster = clusterConfig((f.cluster ?? process.env.CUSP_CLUSTER ?? "localnet") as ClusterName, f.rpc ?? process.env.CUSP_RPC);
const rpc = cluster.rpcUrl;
const programIdFlag = f["program-id"] ?? process.env.CUSP_PROGRAM_ID;
const programId = programIdFlag ? new PublicKey(programIdFlag) : undefined;
/** Stub spot checks compare against the local deterministic stub; they never run against a public cluster. */
const stubSpotChecks = cluster.name === "localnet";
const dataDir = f.data ?? process.env.GATEWAY_DATA ?? ".local/gateway";
const settleMs = Number(f["settle-ms"] ?? 4_000);
const attestMs = Number(f["attest-ms"] ?? 5_000);
mkdirSync(dataDir, { recursive: true });

const connection = new Connection(rpc, "confirmed");
const relayer: CuspClient = createCuspClient({ connection, programId, wallet: keypairWallet(loadKeypair(need(f, "relayer", "GATEWAY_RELAYER"))) });
const attestor: CuspClient = createCuspClient({ connection, programId, wallet: keypairWallet(loadKeypair(need(f, "attestor", "GATEWAY_ATTESTOR"))) });

const log = (msg: string) => console.log(`[gateway] ${msg}`);
const record = (file: string, entry: unknown) => appendFileSync(join(dataDir, file), JSON.stringify(entry, jsonSafe) + "\n");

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

const totals = { requests: 0, served: 0, tokensServed: 0n, failovers: 0, misses: 0, missTokens: 0n, vouchersSettled: 0, settleTxs: 0, attestTxs: 0, rejectedVouchers: 0 };
const recentReceipts: { at: number; channel: string; provider: string; receipt: SignedReceipt }[] = [];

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

// ---------------------------------------------------------------- chat completions

interface ChatBody {
  model: string;
  messages: { role: string; content: string }[];
  max_tokens?: number;
  temperature?: number;
  seed?: number;
  stream?: boolean;
}

const err = (status: number, type: string, message: string, extra: Record<string, unknown> = {}) => ({ status, json: { error: { message, type, ...extra } } });

async function chat(headers: Record<string, string | string[] | undefined>, raw: string) {
  totals.requests++;
  let body: ChatBody;
  try {
    body = JSON.parse(raw) as ChatBody;
  } catch {
    return err(400, "invalid_request_error", "body is not JSON");
  }
  if (typeof body.model !== "string" || !Array.isArray(body.messages)) return err(400, "invalid_request_error", "model and messages are required");
  if (body.stream) return err(400, "invalid_request_error", "this gateway does not stream yet; send stream: false");
  const buyerHeader = headers[HEADERS.buyer];
  if (typeof buyerHeader !== "string") return err(401, "cusp_buyer_required", `send ${HEADERS.buyer}: the base58 owner of your CUSP channels`);
  let buyer: PublicKey;
  try {
    buyer = new PublicKey(buyerHeader);
  } catch {
    return err(400, "invalid_request_error", `${HEADERS.buyer} is not a public key`);
  }
  await ingestVouchers(parseVoucherHeader(headers[HEADERS.vouchers]));

  const mk = await getMarket();
  const model = mk.models.get(body.model);
  if (!model) return err(404, "model_not_found", `model ${body.model} is not registered on CUSP`);
  const pinned = typeof headers[HEADERS.channel] === "string" ? (headers[HEADERS.channel] as string) : null;
  const owned = await relayer.listChannels({ owner: buyer });
  const need = BigInt(promptTokens(body.messages) + (body.max_tokens ?? STUB_DEFAULT_TOKENS));

  type Cand = { c: ChannelView; b: BlockView; p: ProviderView; endpoint: string; s: ChannelState; remaining: bigint; healthy: boolean };
  const cands: Cand[] = [];
  const skipped: { channel: string; reason: string }[] = [];
  for (const c of owned) {
    const b = mk.blocks.get(c.block.toBase58()) ?? (await relayer.getBlock(c.block));
    if (!b || !b.model.equals(model.address)) continue;
    if (pinned && c.address.toBase58() !== pinned) continue;
    const p = mk.providers.get(b.provider.toBase58());
    if (!p) continue;
    const s = stateFor(c, b);
    const endpoint = endpointOf(p);
    const reason = !inWindow(b, mk)
      ? "outside the delivery window"
      : !endpoint
        ? "the gateway holds no manifest for this provider that matches the chain"
        : c.closeRequestedAt > 0
        ? "channel is closing"
        : s.owed > BigInt(s.voucher?.cumulative ?? "0") && s.owed > s.settledOnChain
          ? `unpaid usage: ${s.owed - BigInt(s.voucher?.cumulative ?? "0")} tokens need a voucher`
          : null;
    const missed = s.missRecorded > c.missed ? s.missRecorded : c.missed;
    const remaining = c.deposited - missed - s.owed;
    if (reason) skipped.push({ channel: s.channel, reason });
    else if (remaining < need) skipped.push({ channel: s.channel, reason: `${remaining} tokens left, request needs up to ${need}` });
    else cands.push({ c, b, p, endpoint: endpoint!, s, remaining, healthy: healthOf(p).healthy });
  }
  if (cands.length === 0) {
    return err(402, "cusp_no_claims", `no channel can pay for ${body.model}: hold claims on a live block of this model and open a channel`, { skipped });
  }
  cands.sort((x, y) => Number(y.healthy) - Number(x.healthy) || y.p.scoreBps - x.p.scoreBps || (y.remaining > x.remaining ? 1 : -1));

  const misses: { provider: string; channel: string; tokens: string; reason: string }[] = [];
  const rh = requestHash(body);
  for (const k of cands) {
    const started = Date.now();
    const h = healthOf(k.p);
    let failure: string | null = null;
    let completion: Record<string, unknown> & { choices?: { message: { content: string } }[] } = {};
    let signed: SignedReceipt | undefined;
    try {
      const r = await fetchWithTimeout(
        `${k.endpoint}/v1/chat/completions`,
        { method: "POST", headers: { "content-type": "application/json", "x-cusp-block": k.s.block, "x-cusp-channel": k.s.channel }, body: raw },
        15_000,
      );
      const text = await r.text();
      if (!r.ok) failure = `provider returned ${r.status}: ${text.slice(0, 160)}`;
      else {
        completion = JSON.parse(text);
        signed = completion.cusp_receipt as SignedReceipt | undefined;
        if (!signed) failure = "no receipt";
      }
    } catch (e) {
      failure = `provider unreachable: ${(e as Error).message}`;
    }
    const latency = Date.now() - started;
    if (!failure && signed) {
      const content = completion.choices?.[0]?.message.content ?? "";
      const check = verifyReceipt(signed, { receiptSigners: k.p.receiptSigners, weightsHash: model.weightsHash, model: body.model, requestHash: rh, responseText: content });
      if (signed.receipt.provider !== k.s.provider) check.checks.push({ name: "provider", ok: false });
      if (!check.checks.every((c) => c.ok)) failure = `receipt rejected: ${check.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`;
      else if (BigInt(signed.receipt.totalTokens) > k.remaining) failure = `metered ${signed.receipt.totalTokens} tokens exceeds the channel's ${k.remaining}`;
    }
    h.probesTotal++;
    if (failure || !signed) {
      h.healthy = false;
      h.lastError = failure;
      const tokens = need < k.remaining ? need : k.remaining;
      k.s.missRecorded += tokens;
      k.s.pendingMiss += tokens;
      const evidence = { at: Date.now(), kind: "miss", channel: k.s.channel, block: k.s.block, provider: k.s.provider, tokens: tokens.toString(), requestHash: rh, reason: failure };
      k.s.pendingEvidence.push(evidence);
      record("misses.jsonl", evidence);
      totals.misses++;
      totals.missTokens += tokens;
      misses.push({ provider: k.p.name, channel: k.s.channel, tokens: tokens.toString(), reason: failure ?? "no receipt" });
      log(`miss: ${k.p.name} on ${k.s.channel.slice(0, 8)}… (${tokens} tokens): ${failure}`);
      totals.failovers++;
      continue;
    }
    h.healthy = true;
    h.probesOk++;
    h.latencySum += latency;
    h.latencyN++;
    h.latencyMax = Math.max(h.latencyMax, latency);
    k.s.owed += BigInt(signed.receipt.totalTokens);
    k.s.receipts++;
    totals.served++;
    totals.tokensServed += BigInt(signed.receipt.totalTokens);
    recentReceipts.push({ at: Date.now(), channel: k.s.channel, provider: k.s.provider, receipt: signed });
    if (recentReceipts.length > 500) recentReceipts.shift();
    record("receipts.jsonl", signed);
    const { cusp_receipt: _r, ...rest } = completion;
    const out = {
      ...rest,
      cusp: { receipt: signed, channel: k.s.channel, owed: k.s.owed.toString(), provider: k.s.provider, providerName: k.p.name, stub: body.model.startsWith("cusp-stub/"), misses },
    };
    return {
      headers: { [HEADERS.receipt]: Buffer.from(JSON.stringify(signed)).toString("base64"), [HEADERS.paidChannel]: k.s.channel, [HEADERS.owed]: k.s.owed.toString() },
      json: out,
    };
  }
  return err(502, "cusp_provider_unavailable", "every provider holding your claims failed to serve; the misses are recorded and will be refunded with a penalty at settlement", { misses });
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

const settleNow = serialized(settlePass);
async function settlePass(): Promise<{ vouchers: string[]; misses: string[]; errors: string[] }> {
  const out = { vouchers: [] as string[], misses: [] as string[], errors: [] as string[] };
  try {
    const due: Voucher[] = [];
    for (const s of channels.values()) {
      if (s.voucher && BigInt(s.voucher.cumulative) > s.settledOnChain) {
        const c = await relayer.getChannelAt(new PublicKey(s.channel));
        if (!c) continue;
        s.settledOnChain = c.pendingCumulative;
        if (BigInt(s.voucher.cumulative) > c.pendingCumulative) due.push(s.voucher);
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
            log(`settled voucher ${v.channel.slice(0, 8)}… cumulative ${v.cumulative} tokens`);
          } else log(`voucher ${v.channel.slice(0, 8)}… skipped on chain (see the VoucherSkipped event)`);
          s.settledOnChain = BigInt(v.cumulative);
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
          // Past the grace period, or once expired, the voucher can never settle; stop retrying it.
          if (code === "GraceOver" || code === "WrongBlockState" || code === "VoucherExpired") s.settledOnChain = BigInt(v.cumulative);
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
    totals,
    channels: [...channels.values()].map((s) => ({ ...s, signer: s.signer.toBase58(), pendingEvidence: s.pendingEvidence.length })),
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
    "GET /health": () => ({ json: { ok: true } }),
    "GET /v1/models": async () => ({ json: await models() }),
    "POST /v1/chat/completions": async (req, body) => chat(req.headers, body),
    "POST /cusp/manifests": async (_req, body) => addManifest(body),
    "GET /cusp/manifests": () => ({ json: Object.fromEntries(manifests) }),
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
log(`OpenAI-compatible endpoint on http://127.0.0.1:${port}/v1 (${cluster.name}, rpc ${rpc}); relayer ${relayer.walletKey.toBase58().slice(0, 8)}…, attestor ${attestor.walletKey.toBase58().slice(0, 8)}…`);
