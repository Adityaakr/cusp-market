/**
 * Admission without anyone running it: each step looks at the endpoints connected to the gateway, runs the published
 * admission checks (admission/suite.ts) on one that is due, reports the result, and moves the provider on chain when the
 * rules say so (docs/spec.md sections 6 and 9):
 *
 *   Registered -> Probation   every model of the provider that can be checked has passed admission
 *   Probation  -> Active      7 days on probation, 1,000 organic requests, 5 distinct buyers, no upheld fault
 *
 * It never suspends or slashes anyone. A failed check is reported with its fix and tried again later. Afterwards each
 * admitted endpoint gets a few canaries a day at random times, which its tier rests on.
 *
 * Each step also recounts what the gateway served since the last one (the feed, for manifests it holds references for),
 * and at least hourly reports every checked endpoint's tier, flags and score, so the gateway's routing follows the
 * latest evidence (api/src/verifier/standing.ts) without waiting for the next canary.
 *
 * The caller decides when to step: the `cusp-verifier` Worker does it from a cron and a Durable Object (worker/).
 */
import { createHash } from "node:crypto";

import { Keypair, PublicKey, Transaction } from "@solana/web3.js";

import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import { nodeConnected, runAdmission } from "./admission/suite";
import type { GatewayClient, ProviderStanding } from "./api/client";
import { endpointsFromApi } from "./api/directory";
import { cryptoRandom } from "./canary/prompts";
import { BuyerError } from "./canary/runner";
import { storedPrompts, storedReference, type ReferenceSet } from "./canary/stored";
import { ProviderStatus, setProviderStatusIx } from "./chain/program";
import { dayEpoch } from "./leaves";
import { gateFor, PROBATION_MIN_DAYS } from "./score/probation";
import type { Gate } from "./score/score";
import { scoreEpoch } from "./score/window";
import type { ScoreCoverage } from "./api/contract";
import type { Store } from "./store";
import { Verifier, type EndpointInfo } from "./verifier";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** After a failed admission: an hour, then twice as long each time, at most a day. */
export const retryDelay = (fails: number): number => Math.min(DAY, HOUR * 2 ** Math.max(0, fails - 1));
/** After a run that says nothing about the provider (the verifier's account was refused, the gateway was down). */
const INCONCLUSIVE_RETRY = 30 * MINUTE;
/** A score goes to the directory only once it rests on this much evidence (weighted, over the 14-day window). */
export const SCORE_MIN_CANARIES = 20;
export const SCORE_MIN_ORGANIC = 20;
/** How often each checked endpoint's verdict is reported even when nothing new was bought. */
export const VERDICT_EVERY_MS = HOUR;
/** Feed records recounted per step: inside a Durable Object alarm's CPU budget, about 29,000 a day. */
export const FEED_PER_STEP = 100;
/** How often a provider's standing is read again, by the status it had. */
const STANDING_MS: Record<ProviderStanding["status"], number> = { registered: 0, probation: HOUR, active: DAY, suspended: HOUR, exiting: DAY };

export interface AdmissionState {
  provider: string;
  signer: string;
  model: string;
  manifestRoot: string;
  /** Not before this, unix ms. */
  nextAt: number;
  fails: number;
  passedAt: number | null;
  /** sha256 of the passing report as posted: the reason recorded on chain. */
  reportHash: string | null;
  last: string;
}

export interface LoopOptions {
  gateway: GatewayClient;
  /** Ordinary API keys of the verifier's buyer accounts. */
  keys: string[];
  store: Store;
  references: () => ReferenceSet[];
  tokenizer: (manifestRoot: string) => Promise<PinnedTokenizer> | undefined;
  /** An attestor of the program; without it checks run and are reported, and nothing moves on chain. */
  attestor?: Keypair;
  auditsPerDay?: number;
  /** Canaries per admission (default 12). */
  canaries?: number;
  /** Feed records recounted per step (default FEED_PER_STEP; 0 turns the feed off). */
  feedPerStep?: number;
  now?: () => number;
  rand?: () => number;
  log?: (s: string) => void;
}

export class AdmissionLoop {
  readonly verifier: Verifier;
  private listed = new Map<string, string[]>();
  private readonly now: () => number;
  private readonly rand: () => number;
  private readonly log: (s: string) => void;

  constructor(private readonly o: LoopOptions) {
    this.now = o.now ?? Date.now;
    this.rand = o.rand ?? cryptoRandom;
    this.log = o.log ?? ((s) => console.log(s));
    const set = (root: string) => o.references().find((s) => s.manifestRoot === root) ?? null;
    this.verifier = new Verifier({
      gateway: o.gateway,
      keys: o.keys,
      store: o.store,
      reference: storedReference(set, (root) => this.verifier.tokenizerFor(root)),
      prompts: (root) => (set(root) ? storedPrompts(set(root)!) : []),
      // Only manifests with references: the feed carries other models too, and one tokenizer at a time fits an isolate.
      tokenizer: (root) => (set(root) ? o.tokenizer(root) : undefined),
      listedManifests: (model) => this.listed.get(model) ?? [],
      now: this.now,
      rand: o.rand,
    });
  }

  /** Every endpoint this store has seen, for the Worker's status page. */
  static statesOf(store: Store): AdmissionState[] {
    const rows = store.db.prepare("SELECT v FROM kv WHERE k LIKE 'admission|%' ORDER BY k").all() as { v: string }[];
    return rows.map((r) => JSON.parse(r.v) as AdmissionState);
  }

  private static key = (e: { provider: string; signer: string; manifestRoot: string }) => `admission|${e.provider}|${e.signer}|${e.manifestRoot}`;

  private state(e: EndpointInfo): AdmissionState {
    const v = this.o.store.get(AdmissionLoop.key(e));
    return v ? (JSON.parse(v) as AdmissionState) : { provider: e.provider, signer: e.signer, model: e.model, manifestRoot: e.manifestRoot, nextAt: 0, fails: 0, passedAt: null, reportHash: null, last: "not checked yet" };
  }

  private save(s: AdmissionState): void {
    this.o.store.set(AdmissionLoop.key(s), JSON.stringify(s));
  }

  /** One pass. True when another admission is already due, so the caller should step again soon. */
  async step(): Promise<boolean> {
    const { gateway, store } = this.o;
    const at = this.now();
    // Reports a previous step could not post.
    await this.flush();
    const models = await gateway.getJson<{ data: { id: string; cusp?: { manifests?: { root: string }[] } }[] }>("/v1/models");
    this.listed = new Map(models.data.map((m) => [m.id, (m.cusp?.manifests ?? []).map((x) => x.root)]));
    const roots = new Set(this.o.references().map((s) => s.manifestRoot));
    const all = (await Promise.all([...new Set(this.o.references().map((s) => s.model))].filter((m) => this.listed.has(m)).map((m) => endpointsFromApi(gateway, m)))).flat();
    const mine = all.filter((e) => roots.has(e.manifestRoot));
    for (const e of mine) {
      const s = this.state(e);
      // A node that went away after a failure is likely being fixed: check it as soon as it is back.
      if (!e.connected && s.fails > 0 && s.nextAt > at) this.save({ ...s, nextAt: at });
    }
    // The gateway says "probation" for Registered and Probation alike; other providers are not routed.
    const live = mine.filter((e) => e.connected && (e.status === "probation" || e.status === "active"));

    const due = live.filter((e) => this.state(e).passedAt === null && this.state(e).nextAt <= at).sort((a, b) => this.state(a).nextAt - this.state(b).nextAt);
    if (due[0]) await this.admit(due[0]);

    for (const provider of new Set(live.map((e) => e.provider))) {
      await this.advance(provider, live.filter((e) => e.provider === provider)).catch((e: unknown) => this.log(`standing ${provider}: ${String(e)}`));
    }

    const elapsed = Math.min(HOUR, Math.max(0, at - Number(store.get("audit.last") ?? at)));
    store.set("audit.last", String(at));
    for (const e of live.filter((x) => this.state(x).passedAt !== null)) {
      const suspect = store.get(`suspect|${e.provider}|${e.manifestRoot}`) === "1";
      if (this.rand() >= ((this.o.auditsPerDay ?? 6) * (suspect ? 10 : 1) * elapsed) / DAY) continue;
      try {
        const run = await this.verifier.canary(e);
        this.log(`canary ${e.provider} ${e.model}: ${run.row.pass ? "pass" : "fail"}`);
        // Reported with the next hourly verdict, not now: a report right after it would tell the provider which request was a test.
        this.judge(e, false);
      } catch (err) {
        this.log(`canary ${e.provider}: ${String(err)}`);
      }
    }
    // Real traffic since the last step: recounts (credits for over-billing, the usage flag) and organic outcomes.
    if ((this.o.feedPerStep ?? FEED_PER_STEP) > 0) await this.verifier.ingestFeed(1, this.o.feedPerStep ?? FEED_PER_STEP).catch((err: unknown) => this.log(`feed: ${String(err)}`));
    // Endpoints admission has judged, passed or failed: a run that said nothing about a provider reports nothing.
    for (const e of live.filter((x) => this.state(x).passedAt !== null || this.state(x).fails > 0)) {
      const key = `verdict.at|${e.provider}|${e.manifestRoot}`;
      if (at - Number(store.get(key) ?? 0) < VERDICT_EVERY_MS) continue;
      store.set(key, String(at));
      this.judge(e);
    }
    await this.flush();
    return due.length > 1;
  }

  /** The endpoint's score today (spec section 9) and whether it rests on enough evidence to go to the directory. */
  scoreOf(e: EndpointInfo): ScoreCoverage | null {
    const now = this.now();
    const today = dayEpoch(now);
    const fault = this.o.store
      .reports("incident")
      .some((r) => r.kind === "incident" && r.severity === "deterministic" && r.endpoint.provider === e.provider && r.endpoint.manifestRoot === e.manifestRoot && r.at >= now - 30 * DAY);
    // The directory says "probation" for Registered and Probation alike, and "active" for house and graduated providers.
    const gate: Gate = fault ? "fault" : e.status === "active" ? "ok" : "probation";
    const s = scoreEpoch(this.o.store.outcomes(today - 13, today), today, (p, m) => (p === e.provider && m === e.manifestRoot ? gate : "ok")).find((x) => x.provider === e.provider && x.manifestRoot === e.manifestRoot);
    if (!s) return null;
    const canaries = s.counts.canary.n;
    const organic = s.counts.organic.n;
    return { bps: s.scoreBps, posted: canaries >= SCORE_MIN_CANARIES && organic >= SCORE_MIN_ORGANIC, gate, canaries: Math.round(canaries * 100) / 100, organic: Math.round(organic * 100) / 100 };
  }

  private async admit(e: EndpointInfo): Promise<void> {
    const s = this.state(e);
    const set = this.o.references().find((x) => x.manifestRoot === e.manifestRoot)!;
    // Written first: a run cut short waits like any other inconclusive one instead of starting over at once.
    this.save({ ...s, nextAt: this.now() + INCONCLUSIVE_RETRY, last: "running" });
    try {
      const a = await runAdmission(this.verifier, this.o.gateway, this.o.keys, e, this.listed.get(e.model) ?? [], {
        canaries: this.o.canaries,
        referenceTools: Object.values(set.modes).map((m) => m.tools),
        health: (signer) => nodeConnected(this.o.gateway, signer),
      });
      const failed = a.checks.filter((c) => !c.ok).map((c) => c.name);
      this.log(`admission ${e.provider} ${e.model}: ${a.passed ? "passed" : `failed (${failed.join(", ")})`}`);
      if (a.passed) this.save({ ...s, fails: 0, passedAt: this.now(), nextAt: 0, reportHash: createHash("sha256").update(JSON.stringify(a.report)).digest("hex"), last: "passed" });
      else this.save({ ...s, fails: s.fails + 1, nextAt: this.now() + retryDelay(s.fails + 1), last: `failed: ${failed.join(", ")}` });
      this.judge(e);
    } catch (err) {
      const why = err instanceof BuyerError ? err.message : `did not finish: ${String(err)}`;
      this.log(`admission ${e.provider} ${e.model}: ${why}`);
      this.save({ ...s, nextAt: this.now() + INCONCLUSIVE_RETRY, last: why.slice(0, 300) });
    }
    await this.flush();
  }

  /** The endpoint's tier, flags and score after new checks; queues its report. */
  private judge(e: EndpointInfo, queue = true): void {
    const score = this.scoreOf(e);
    const v = this.verifier.verdict(e, score?.posted ? score.bps : null, score ?? undefined, queue);
    this.o.store.set(`suspect|${e.provider}|${e.manifestRoot}`, v.band.verdict === "suspect" ? "1" : "0");
  }

  private async flush(): Promise<void> {
    await this.verifier.flush().catch((e: unknown) => this.log(`reports: ${String(e)}`));
  }

  private async advance(provider: string, eps: EndpointInfo[]): Promise<void> {
    if (!this.o.attestor) return;
    const states = eps.map((e) => this.state(e));
    if (!states.every((s) => s.passedAt !== null)) return;
    const key = `standing|${provider}`;
    const known = JSON.parse(this.o.store.get(key) ?? "null") as { status: ProviderStanding["status"]; at: number } | null;
    if (known && this.now() - known.at < STANDING_MS[known.status]) return;
    const st = await this.o.gateway.standing(provider);
    this.o.store.set(key, JSON.stringify({ status: st.status, at: this.now() }));

    if (st.status === "registered") return this.move(st, "Probation", states.sort((a, b) => a.passedAt! - b.passedAt!).at(-1)!.reportHash!);
    if (st.status !== "probation") return;
    const today = dayEpoch(this.now());
    const faults = this.o.store.reports("incident").flatMap((r) => (r.kind === "incident" && r.severity === "deterministic" && r.endpoint.provider === provider ? [dayEpoch(r.at)] : []));
    const gate = gateFor({ firstSeenEpoch: dayEpoch(st.statusAt), organicAttempts: st.organicRequests, distinctBuyers: st.distinctBuyers, lastFaultEpoch: faults.length ? Math.max(...faults) : null, probationEndedEpoch: null }, today);
    if (gate !== "ok" || this.now() - st.statusAt < PROBATION_MIN_DAYS * DAY) return;
    if (eps.some((e) => this.verifier.verdict(e).flags.length > 0)) return;
    await this.move(st, "Active", createHash("sha256").update(`cusp.probation.v1|${provider}|${st.statusAt}|${st.organicRequests}|${st.distinctBuyers}`).digest("hex"));
  }

  private async move(st: ProviderStanding, to: keyof typeof ProviderStatus, reasonHash: string): Promise<void> {
    const attestor = this.o.attestor!;
    const tx = new Transaction({ feePayer: attestor.publicKey, recentBlockhash: st.blockhash }).add(setProviderStatusIx({ attestor: attestor.publicKey, provider: new PublicKey(st.provider), status: ProviderStatus[to], reasonHash }));
    tx.sign(attestor);
    const r = await this.o.gateway.sendStatus(st.provider, tx.serialize().toString("base64"));
    this.o.store.set(`standing|${st.provider}`, JSON.stringify({ status: to.toLowerCase(), at: this.now() }));
    this.log(`status ${st.provider}: ${st.status} -> ${to.toLowerCase()} ${r.signature}`);
  }
}
