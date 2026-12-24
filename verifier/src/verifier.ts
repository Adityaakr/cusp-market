/**
 * The verifier service: admission, canaries, recounts of organic traffic, per-endpoint verdicts (tier, coverage,
 * flags, incidents), and the outcomes the daily score reads. Reports queue in the store and are posted to the api
 * (`POST /v1/verifier/reports`, docs/spec.md section 6).
 */
import { createHash } from "node:crypto";

import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import type { GatewayClient } from "./api/client";
import type { EndpointRef, FeedRecord, OfferTerms, Report, Tier } from "./api/contract";
import { decideBand, DEFAULT_BAND, type BandDecision, type BandPolicy } from "./canary/band";
import { runCanary, type CanaryRun, type ReferenceSource } from "./canary/runner";
import { dayEpoch } from "./leaves";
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
  band?: BandPolicy;
  usagePolicy?: UsagePolicy;
  now?: () => number;
  rand?: () => number;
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

const reportId = (...parts: (string | number)[]) => createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);

export interface Verdict {
  endpoint: EndpointRef;
  tier: Tier;
  band: BandDecision;
  usage: UsageDecision;
  flags: string[];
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

  /** Buy one canary against an endpoint and book everything it shows. */
  async canary(ep: EndpointInfo, purpose: "admission" | "audit" = "audit", opts: Parameters<typeof runCanary>[3] = {}): Promise<CanaryRun> {
    const tok = await this.tokenizerFor(ep.manifestRoot);
    const run = await runCanary({ gateway: this.o.gateway, keys: this.o.keys, reference: this.o.reference, tokenizer: tok, listedManifests: this.o.listedManifests, offer: ep.offer, store: this.store, band: this.band, rand: this.o.rand, now: this.o.now }, ep, purpose, opts);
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
  async ingestFeed(maxPages = 20): Promise<number> {
    let after = this.store.get("feed.cursor") ?? "";
    let n = 0;
    for (let i = 0; i < maxPages; i++) {
      const page = await this.o.gateway.feed(after);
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
        const rc = recount(await tok, { requestId: rec.requestId, request: { messages: rec.request.messages, tools: rec.request.tools }, response: rec.response, reported: { prompt: r.promptTokens, completion: r.completionTokens, cached: r.cachedTokens }, billedMicro: BigInt(rec.billedMicro), offer: rec.offer });
        this.bookRecount(rec.requestId, ep, rc, rec.buyer, r.completionTokens);
        usageOk = rc.recountable ? rc.usageOk : null;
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

  /** The endpoint's tier and flags from the last 7 days of canaries and recounts; queues the report and incidents. */
  verdict(ep: EndpointInfo | EndpointRef, scoreBps: number | null = null): Verdict {
    const now = this.now();
    const since = now - this.band.windowDays * 86_400_000;
    const canaries = this.store.canaries(ep.provider, ep.manifestRoot, since);
    const band = decideBand(canaries.filter((c) => c.pass).length, canaries.length, this.band);
    const usage = decideUsage(this.store.recounts(ep.provider, ep.manifestRoot, now - this.usagePolicy.windowDays * 86_400_000), this.usagePolicy);
    const flags: string[] = [];
    if (usage.flagged) flags.push("usage_inflation");
    if (band.verdict === "fail") flags.push("canary_band");
    if (band.verdict === "suspect") flags.push("canary_suspect");
    const metered = !!this.o.tokenizer(ep.manifestRoot) && usage.recounted > 0 && !usage.flagged;
    const audited = metered && band.verdict === "pass";
    const tier: Tier = audited ? "audited" : metered ? "metered" : "signed";
    const day = dayEpoch(now);
    const r = ref(ep);
    this.store.queue({ kind: "endpoint", id: reportId("endpoint", r.provider, r.manifestRoot, now), at: now, endpoint: r, tier, coverage: { recounted: usage.recounted, recountable: usage.recountable, canaries7d: band.n, canaryPassShare: band.passShare, auditRate: band.verdict === "suspect" ? 0.2 : 0.02 }, flags, scoreBps });
    if (usage.flagged) {
      this.store.queue({ kind: "incident", id: reportId("incident", "usage", r.provider, r.manifestRoot, day), at: now, endpoint: r, severity: "statistical", code: "usage_inflation", summary: `${((usage.overShare ?? 0) * 100).toFixed(0)}% of ${usage.recounted} recounted responses billed beyond the pinned-tokenizer count (${((usage.excess ?? 0) * 100).toFixed(2)}% excess tokens); buyers credited`, evidence: { ...usage } });
    }
    if (band.verdict === "fail") {
      this.store.queue({ kind: "incident", id: reportId("incident", "band", r.provider, r.manifestRoot, day), at: now, endpoint: r, severity: "statistical", code: "canary_band", summary: `${band.passes} of ${band.n} canaries inside the reference band (honest hosts pass ${(this.band.honestPass * 100).toFixed(0)}%+; p = ${band.pHonest.toExponential(2)})`, evidence: { ...band } });
    }
    return { endpoint: r, tier, band, usage, flags };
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
