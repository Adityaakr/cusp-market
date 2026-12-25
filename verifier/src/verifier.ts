/**
 * The verifier service: admission, canaries, recounts of organic traffic, per-endpoint verdicts (tier, coverage,
 * flags, incidents), and the outcomes the daily score reads. Reports queue in the store and are posted to the api
 * (`POST /v1/verifier/reports`, docs/spec.md section 6).
 */
import { createHash } from "node:crypto";

import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import type { GatewayClient } from "./api/client";
import type { EndpointRef, FeedRecord, OfferTerms, Report, ScoreCoverage, Tier } from "./api/contract";
import { decideBand, DEFAULT_BAND, type BandDecision, type BandPolicy } from "./canary/band";
import { CANARY_POOL, pick, type CanaryPrompt } from "./canary/prompts";
import { runCanary, type CanaryRun, type ReferenceSource } from "./canary/runner";
import { decideDifr, deploymentKey, DEFAULT_DIFR_POLICY, summarize, type DifrDecision, type DifrPolicy } from "./difr/stats";
import { DEFAULT_SAMPLE_RATE, epochSecret, inSample, secretCommitment } from "./difr/sample";
import { scoreItemFor, type DifrScorer } from "./difr/scorer";
import { dayEpoch } from "./leaves";
import { FLAG_FIX } from "./operator";
import { developerShare, usageTree, type UsageDay } from "./claims/usage";
import { buildTree, hashLeaf, proofFor, toHex } from "./merkle";
import { encodeScoreLeaf } from "./leaves";
import type { Gate } from "./score/score";
import { leafOf, scoreEpoch } from "./score/window";
import { recount, type RecountResult } from "./recount/recount";
import type { RecountRow, Store } from "./store";

export interface EndpointInfo extends EndpointRef {
  signer: string;
  supports: { tools: boolean; json: boolean; reasoning: boolean };
  offer: OfferTerms;
  capacity: number;
  connected: boolean;
  status: string;
}

export interface VerifierOptions {
  gateway: GatewayClient;
  keys: string[];
  store: Store;
  reference: ReferenceSource;
  /** Pinned tokenizer for a manifest, or undefined when none is pinned. */
  tokenizer: (manifestRoot: string) => Promise<PinnedTokenizer> | undefined;
  listedManifests: (model: string) => string[];
  /** Prompts the reference can answer; the whole pool by default. */
  prompts?: (manifestRoot: string) => CanaryPrompt[];
  band?: BandPolicy;
  usagePolicy?: UsagePolicy;
  now?: () => number;
  rand?: () => number;
  /** Token-DiFR re-scoring of a secret sample of organic traffic (tier `re-executed`). */
  difr?: DifrOptions;
}

export interface DifrOptions {
  scorer: DifrScorer;
  /** 32 random bytes; the day's sampling secret derives from it (difr/sample.ts). Keep it off the repo. */
  master: Uint8Array;
  rate?: number;
  policy?: DifrPolicy;
}

export interface UsagePolicy {
  /** Recounted requests needed before the flag can be raised. */
  minRecounts: number;
  /** Share of recounted responses billed beyond the recount. Honest engines measured 0 (E3). */
  maxOverShare: number;
  /** Disallowed tokens over billed tokens, in aggregate. */
  maxExcess: number;
  windowDays: number;
}

export const DEFAULT_USAGE_POLICY: UsagePolicy = { minRecounts: 10, maxOverShare: 0.25, maxExcess: 0.005, windowDays: 7 };

export interface UsageDecision {
  flagged: boolean;
  recounted: number;
  recountable: number;
  overShare: number | null;
  excess: number | null;
}

export function decideUsage(rows: RecountRow[], p: UsagePolicy = DEFAULT_USAGE_POLICY): UsageDecision {
  const counted = rows.filter((r) => r.recountable && r.usageOk !== null);
  const over = counted.filter((r) => r.usageOk === false).length;
  const disallowed = counted.reduce((a, r) => a + r.disallowedPrompt + r.disallowedCompletion, 0);
  const billed = counted.reduce((a, r) => a + (r.countedCompletion ?? 0) + (r.countedPrompt ?? 0), 0);
  const overShare = counted.length ? over / counted.length : null;
  const excess = billed ? disallowed / billed : null;
  const flagged = counted.length >= p.minRecounts && overShare !== null && overShare > p.maxOverShare && excess !== null && excess > p.maxExcess;
  return { flagged, recounted: counted.length, recountable: rows.length, overShare, excess };
}

/**
 * A buyer picks the messages and a provider the answer, and a chat template may refuse either. Such a request counts as
 * one that cannot be recounted; if it threw instead, the feed would stop at it and nobody's usage would be checked again.
 */
function recountSafely(...a: Parameters<typeof recount>): RecountResult {
  try {
    return recount(...a);
  } catch (e) {
    return { recountable: false, reason: `the recount failed: ${String((e as Error)?.message ?? e).slice(0, 200)}` };
  }
}

const reportId = (...parts: (string | number)[]) => createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);

export interface Verdict {
  endpoint: EndpointRef;
  tier: Tier;
  band: BandDecision;
  usage: UsageDecision;
  flags: string[];
  difr: DifrDecision;
}

export class Verifier {
  readonly store: Store;
  private readonly band: BandPolicy;
  private readonly usagePolicy: UsagePolicy;

  constructor(private readonly o: VerifierOptions) {
    this.store = o.store;
    this.band = o.band ?? DEFAULT_BAND;
    this.usagePolicy = o.usagePolicy ?? DEFAULT_USAGE_POLICY;
  }

  now(): number {
    return (this.o.now ?? Date.now)();
  }

  async tokenizerFor(manifestRoot: string): Promise<PinnedTokenizer> {
    const t = this.o.tokenizer(manifestRoot);
    if (!t) throw new Error(`no pinned tokenizer for manifest ${manifestRoot}`);
    return t;
  }

  /** A prompt drawn at random from those the reference can answer. */
  prompt(manifestRoot: string): CanaryPrompt {
    return pick(this.o.prompts?.(manifestRoot) ?? CANARY_POOL, this.o.rand);
  }

  /** Buy one canary against an endpoint and book everything it shows. */
  async canary(ep: EndpointInfo, purpose: "admission" | "audit" = "audit", opts: Parameters<typeof runCanary>[3] = {}): Promise<CanaryRun> {
    const tok = await this.tokenizerFor(ep.manifestRoot);
    const run = await runCanary({ gateway: this.o.gateway, keys: this.o.keys, reference: this.o.reference, tokenizer: tok, listedManifests: this.o.listedManifests, offer: ep.offer, store: this.store, band: this.band, rand: this.o.rand, now: this.o.now }, ep, purpose, { ...opts, prompt: opts.prompt ?? this.prompt(ep.manifestRoot) });
    const r = run.result;
    if (run.recount && r.cusp) this.bookRecount(r.cusp.requestId, ep, run.recount, "verifier", r.cusp.receipt?.receipt.completionTokens ?? null);
    this.store.addOutcome(run.row.requestId, {
      epoch: dayEpoch(run.row.at),
      provider: ep.provider,
      manifestRoot: ep.manifestRoot,
      kind: "canary",
      buyer: null,
      spentMicro: BigInt(r.cusp?.costMicro ?? "0"),
      ok: run.row.ok,
      canaryPass: run.row.pass,
      usageOk: run.recount && run.recount.recountable ? run.recount.usageOk : null,
      ttftMs: run.row.ttftMs,
      tps: run.row.tps,
    });
    if (r.cusp) this.store.queue({ kind: "audit", id: reportId("audit", "canary", r.cusp.requestId), at: run.row.at, requestId: r.cusp.requestId, endpoint: ref(ep), method: "canary", ok: run.row.pass, detail: { checks: run.row.checks, prefixShare: run.row.prefixShare } });
    // A receipt that does not match what was relayed is a deterministic fault (spec section 6).
    const fault = run.row.checks.find((c) => c.name.startsWith("receipt ") && !c.ok);
    if (fault && r.cusp) {
      this.store.queue({ kind: "incident", id: reportId("incident", "receipt", r.cusp.requestId), at: run.row.at, endpoint: ref(ep), severity: "deterministic", code: fault.name === "receipt manifest" ? "manifest_mismatch" : "receipt_fault", summary: `canary ${r.cusp.requestId}: ${fault.name} failed`, evidence: { requestId: r.cusp.requestId, check: fault, receipt: r.cusp.receipt } });
    }
    return run;
  }

  private bookRecount(requestId: string, ep: EndpointRef, rc: RecountResult, buyer: string, reportedCompletion: number | null): void {
    const at = this.now();
    if (!rc.recountable) {
      this.store.addRecount({ requestId, at, provider: ep.provider, manifestRoot: ep.manifestRoot, recountable: false, usageOk: null, disallowedPrompt: 0, disallowedCompletion: 0, reportedCompletion, countedCompletion: null, countedPrompt: null, buyerCreditMicro: 0n, reason: rc.reason });
      return;
    }
    this.store.addRecount({ requestId, at, provider: ep.provider, manifestRoot: ep.manifestRoot, recountable: true, usageOk: rc.usageOk, disallowedPrompt: rc.metered.disallowed.prompt, disallowedCompletion: rc.metered.disallowed.completion, reportedCompletion, countedCompletion: rc.counted.completion, countedPrompt: rc.counted.prompt, buyerCreditMicro: rc.buyerCreditMicro, reason: null });
    this.store.queue({ kind: "audit", id: reportId("audit", "recount", requestId), at, requestId, endpoint: ref(ep), method: "recount", ok: rc.usageOk, detail: { counted: rc.counted, billed: rc.metered.billed, disallowed: rc.metered.disallowed, flags: rc.metered.flags } });
    if (!rc.usageOk && (rc.buyerCreditMicro > 0n || rc.providerCreditMicro > 0n)) {
      this.store.queue({ kind: "credit", id: reportId("credit", requestId), at, requestId, buyer, provider: ep.provider, buyerMicro: rc.buyerCreditMicro.toString(), providerMicro: rc.providerCreditMicro.toString(), reason: "usage_over_report", disallowed: rc.metered.disallowed });
    }
  }

  /** Recount and score organic requests from the api's feed. Returns how many records were read. */
  async ingestFeed(maxPages = 20, limit?: number): Promise<number> {
    // The gateway takes a numeric cursor; 0 is before the first request.
    let after = this.store.get("feed.cursor") || "0";
    let n = 0;
    for (let i = 0; i < maxPages; i++) {
      const page = await this.o.gateway.feed(after, limit);
      for (const rec of page.records) {
        await this.ingest(rec);
        n++;
      }
      after = page.next;
      this.store.set("feed.cursor", after);
      if (page.records.length === 0) break;
    }
    return n;
  }

  async ingest(rec: FeedRecord): Promise<void> {
    const ep: EndpointRef = { provider: rec.provider, model: rec.model, manifestRoot: rec.manifestRoot };
    // The verifier's own canaries come back through the feed too; they were judged when bought.
    if (this.store.hasRecount(rec.requestId) || this.store.canaries(rec.provider, rec.manifestRoot, rec.ts - 1).some((c) => c.requestId === rec.requestId)) return;
    let usageOk: boolean | null = null;
    if (rec.status === "ok" && rec.receipt && rec.response) {
      const tok = this.o.tokenizer(rec.manifestRoot);
      if (tok) {
        const r = rec.receipt.receipt;
        const rc = recountSafely(await tok, { requestId: rec.requestId, request: { messages: rec.request.messages, tools: rec.request.tools }, response: rec.response, reported: { prompt: r.promptTokens, completion: r.completionTokens, cached: r.cachedTokens }, billedMicro: BigInt(rec.billedMicro), offer: rec.offer });
        this.bookRecount(rec.requestId, ep, rc, rec.buyer, r.completionTokens);
        // The developer's share follows what the buyer finally pays: credited requests count at the recount.
        const fair = rc.recountable && !rc.usageOk ? { promptTokens: rc.metered.billed.prompt, completionTokens: rc.metered.billed.completion, cachedTokens: rc.metered.billed.cachedPrompt } : undefined;
        if (BigInt(rec.billedMicro) > 0n) this.store.addUsage(rec.requestId, dayEpoch(rec.ts), rec.manifestRoot, rec.buyer, developerShare(rec, fair));
        usageOk = rc.recountable ? rc.usageOk : null;
        if (this.o.difr && this.difrSampled(rec)) await this.rescore(rec, await tok).catch((e) => this.store.set(`difr.error.${rec.requestId}`, String(e)));
      }
    }
    const r = rec.receipt?.receipt;
    // 429s at or above declared capacity are the gateway's doing, not the provider's (score inputs, spec section 9).
    const counts = !(rec.status === "rate_limited" && rec.belowCapacity === false);
    if (!counts) return;
    const decodeS = r ? (r.latencyMs - r.ttftMs) / 1000 : 0;
    this.store.addOutcome(rec.requestId, {
      epoch: dayEpoch(rec.ts),
      provider: rec.provider,
      manifestRoot: rec.manifestRoot,
      kind: "organic",
      buyer: rec.buyer,
      spentMicro: BigInt(rec.billedMicro),
      ok: rec.status === "ok" || rec.status === "empty",
      usageOk,
      ttftMs: r?.ttftMs ?? null,
      tps: r && decodeS > 0 && r.completionTokens > 1 ? (r.completionTokens - 1) / decodeS : null,
    });
  }

  /** Whether a feed record falls in the day's secret sample (ten times the rate while the endpoint is suspect). */
  difrSampled(rec: FeedRecord): boolean {
    const d = this.o.difr;
    if (!d) return false;
    const suspect = this.store.get(`difr.suspect.${rec.provider}.${rec.manifestRoot}`) === "1";
    return inSample(epochSecret(d.master, dayEpoch(rec.ts)), rec.requestId, Math.min(1, (d.rate ?? DEFAULT_SAMPLE_RATE) * (suspect ? 10 : 1)));
  }

  /** The commitment to publish before `epoch` starts, and the secret to reveal once it has ended. */
  difrCommitment(epoch: number): { epoch: number; commitment: string; secret?: string } {
    const s = epochSecret(this.o.difr!.master, epoch);
    return { epoch, commitment: secretCommitment(s), ...(epoch < dayEpoch(this.now()) ? { secret: Buffer.from(s).toString("hex") } : {}) };
  }

  /**
   * The day's score tree from the outcomes of the 14-day window: queues one `score` report per leaf and returns the
   * root. `gateOf` gives each endpoint's gate; by default an endpoint with a deterministic incident in the last 30
   * days is gated to 0 and every other endpoint counts as out of probation (pass the api's probation status to refine).
   */
  scoreDay(epoch: number, gateOf?: (provider: string, manifestRoot: string) => Gate): { epoch: number; root: string; leaves: (Report & { kind: "score" })[] } {
    const since = (epoch - 29) * 86_400_000;
    const faulted = new Set(this.store.reports("incident").filter((r) => r.kind === "incident" && r.severity === "deterministic" && r.at >= since && r.at < (epoch + 1) * 86_400_000).map((r) => (r.kind === "incident" ? `${r.endpoint.provider}|${r.endpoint.manifestRoot}` : "")));
    const gate = gateOf ?? ((p: string, m: string): Gate => (faulted.has(`${p}|${m}`) ? "fault" : "ok"));
    const scores = scoreEpoch(this.store.outcomes(epoch - 13, epoch), epoch, gate);
    if (!scores.length) return { epoch, root: "", leaves: [] };
    const encoded = scores.map((x) => ({ leaf: leafOf(x), bytes: encodeScoreLeaf(leafOf(x)), gate: gate(x.provider, x.manifestRoot) }));
    const tree = buildTree(encoded.map((e) => hashLeaf(e.bytes)));
    const root = toHex(tree.root);
    const at = this.now();
    const leaves = encoded.map((e) => {
      const h = hashLeaf(e.bytes);
      const r: Report & { kind: "score" } = { kind: "score", id: reportId("score", String(epoch), toHex(h)), at, epoch, root, leaf: e.leaf, bytes: toHex(e.bytes), hash: toHex(h), proof: proofFor(tree, h).map(toHex), gate: e.gate };
      this.store.queue(r);
      return r;
    });
    return { epoch, root, leaves };
  }

  /** The day's usage root over independent buyers (`excludeBuyers`: hashed accounts that do not accrue); queues it. */
  usageDay(epoch: number, excludeBuyers: Set<string> = new Set()): UsageDay {
    const day = usageTree(this.store.usageRows(epoch), epoch, excludeBuyers);
    if (day.entries.length) {
      this.store.queue({ kind: "usage", id: reportId("usage", String(epoch), day.root), at: this.now(), epoch, root: day.root, totalMicro: day.totalMicro.toString(), entries: day.entries.map((e) => ({ manifestRoot: e.manifestRoot, amountMicro: e.amountMicro.toString(), requests: e.requests, bytes: e.bytes, hash: e.hash, proof: e.proof })) });
    }
    return day;
  }

  /** Queue tomorrow's commitment and yesterday's secret (idempotent per epoch and kind). */
  queueSampleDisclosures(): void {
    if (!this.o.difr) return;
    const today = dayEpoch(this.now());
    const next = this.difrCommitment(today + 1);
    const prev = this.difrCommitment(today - 1);
    this.store.queue({ kind: "sample", id: reportId("sample", "commit", next.epoch), at: this.now(), epoch: next.epoch, commitment: next.commitment, secret: null });
    this.store.queue({ kind: "sample", id: reportId("sample", "reveal", prev.epoch), at: this.now(), epoch: prev.epoch, commitment: prev.commitment, secret: prev.secret ?? null });
  }

  /** Re-score one served request on the reference and book the margins. */
  async rescore(rec: FeedRecord, tok: PinnedTokenizer): Promise<void> {
    const d = this.o.difr!;
    const r = rec.receipt!.receipt;
    const prepared = scoreItemFor(tok, rec.request, rec.response!, r);
    if (!prepared.ok) return;
    const [scored] = await d.scorer.score([prepared.item]);
    if (!scored) return;
    const policy = d.policy ?? DEFAULT_DIFR_POLICY;
    const key = deploymentKey(r.manifestRoot, r.quantization, r.engine, r.engineVersion, r.gpuClass);
    const sum = summarize(scored.margins, scored.exact, policy.clip);
    const at = this.now();
    this.store.addDifr({ requestId: rec.requestId, at, provider: rec.provider, manifestRoot: rec.manifestRoot, key, ...sum });
    const cal = this.store.calibration(key);
    this.store.queue({ kind: "audit", id: reportId("audit", "token-difr", rec.requestId), at, requestId: rec.requestId, endpoint: { provider: rec.provider, model: rec.model, manifestRoot: rec.manifestRoot }, method: "token-difr", ok: !cal || sum.sum / Math.max(sum.tokens, 1) <= cal.mu + policy.zFail * Math.sqrt(Math.max(cal.tau2, policy.tau2Floor) / Math.max(sum.tokens, 1)), detail: { key, ...sum, meanMargin: sum.tokens ? sum.sum / sum.tokens : null, calibrated: !!cal } });
  }

  /** Token-DiFR decision for an endpoint over the window, against the calibration of the class it was served on. */
  difrDecision(ep: EndpointRef): DifrDecision {
    const policy = this.o.difr?.policy ?? DEFAULT_DIFR_POLICY;
    const rows = this.store.difr(ep.provider, ep.manifestRoot, this.now() - policy.windowDays * 86_400_000);
    if (!rows.length) return decideDifr(null, []);
    // An endpoint serves on one class at a time; judge the rows of its latest one.
    const key = rows[rows.length - 1]!.key;
    return decideDifr(this.store.calibration(key), rows.filter((x) => x.key === key), policy);
  }

  /**
   * The endpoint's tier and flags from the last 7 days of canaries and recounts; queues the report and incidents unless
   * `queue` is false (right after an audit canary, whose timing must not show in what the gateway publishes).
   */
  verdict(ep: EndpointInfo | EndpointRef, scoreBps: number | null = null, score?: ScoreCoverage, queue = true): Verdict {
    const now = this.now();
    const since = now - this.band.windowDays * 86_400_000;
    const canaries = this.store.canaries(ep.provider, ep.manifestRoot, since);
    const band = decideBand(canaries.filter((c) => c.pass).length, canaries.length, this.band);
    const usage = decideUsage(this.store.recounts(ep.provider, ep.manifestRoot, now - this.usagePolicy.windowDays * 86_400_000), this.usagePolicy);
    const flags: string[] = [];
    if (usage.flagged) flags.push("usage_inflation");
    if (band.verdict === "fail") flags.push("canary_band");
    if (band.verdict === "suspect") flags.push("canary_suspect");
    const difr = this.difrDecision(ep);
    if (difr.verdict === "fail") flags.push("difr_band");
    if (difr.verdict === "suspect") flags.push("difr_suspect");
    this.store.set(`difr.suspect.${ep.provider}.${ep.manifestRoot}`, difr.verdict === "suspect" ? "1" : "0");
    const metered = !!this.o.tokenizer(ep.manifestRoot) && usage.recounted > 0 && !usage.flagged;
    const audited = metered && band.verdict === "pass";
    const reexecuted = audited && difr.verdict === "pass";
    const tier: Tier = reexecuted ? "re-executed" : audited ? "audited" : metered ? "metered" : "signed";
    const day = dayEpoch(now);
    const r = ref(ep);
    if (!queue) return { endpoint: r, tier, band, usage, flags, difr };
    this.store.queue({ kind: "endpoint", id: reportId("endpoint", r.provider, r.manifestRoot, now), at: now, endpoint: r, tier, coverage: { recounted: usage.recounted, recountable: usage.recountable, canaries7d: band.n, canaryPassShare: band.passShare, auditRate: band.verdict === "suspect" ? 0.2 : 0.02, rescored7d: difr.requests, difrZ: difr.z, ...(score ? { score } : {}) }, flags, fixes: Object.fromEntries(flags.filter((x) => FLAG_FIX[x]).map((x) => [x, FLAG_FIX[x]!])), scoreBps });
    if (usage.flagged) {
      this.store.queue({ kind: "incident", id: reportId("incident", "usage", r.provider, r.manifestRoot, day), at: now, endpoint: r, severity: "statistical", code: "usage_inflation", summary: `${((usage.overShare ?? 0) * 100).toFixed(0)}% of ${usage.recounted} recounted responses billed beyond the pinned-tokenizer count (${((usage.excess ?? 0) * 100).toFixed(2)}% excess tokens); buyers credited`, evidence: { ...usage } });
    }
    if (band.verdict === "fail") {
      this.store.queue({ kind: "incident", id: reportId("incident", "band", r.provider, r.manifestRoot, day), at: now, endpoint: r, severity: "statistical", code: "canary_band", summary: `${band.passes} of ${band.n} canaries inside the reference band (honest hosts pass ${(this.band.honestPass * 100).toFixed(0)}%+; p = ${band.pHonest.toExponential(2)})`, evidence: { ...band } });
    }
    if (difr.verdict === "fail") {
      this.store.queue({ kind: "incident", id: reportId("incident", "difr", r.provider, r.manifestRoot, day), at: now, endpoint: r, severity: "statistical", code: "difr_band", summary: `${difr.requests} re-scored requests (${difr.tokens} tokens) average a ${difr.meanMargin?.toFixed(3)} logit margin behind the reference under their seeds, outside the calibrated band (z = ${difr.z?.toFixed(1)})`, evidence: { ...difr } });
    }
    return { endpoint: r, tier, band, usage, flags, difr };
  }

  /** Post queued reports; returns how many the api accepted. */
  async flush(): Promise<number> {
    let total = 0;
    for (;;) {
      const batch = this.store.pending(200);
      if (!batch.length) return total;
      const res = await this.o.gateway.postReports(batch);
      this.store.markPosted(batch.map((b) => b.id));
      total += res.accepted;
    }
  }

  queue(r: Report): void {
    this.store.queue(r);
  }
}

export const ref = (e: EndpointRef): EndpointRef => ({ provider: e.provider, model: e.model, manifestRoot: e.manifestRoot });
export { reportId };
