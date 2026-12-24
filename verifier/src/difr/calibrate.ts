/**
 * Calibrating Token-DiFR for one deployment class, and the V2 proof run.
 *
 * An honest deployment of the class (the pinned weights on the engine version and GPU class providers declare) answers
 * N seeded requests drawn from the canary pool; the reference scores them; the first half fits mu and tau^2, the second
 * half is held out and cut into decision windows, which must stay inside the false-fail target. Challenger deployments
 * (a 4-bit build, another model) answer the same kind of traffic and should fail.
 */
import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import { chatCompletion } from "../api/client";
import { CANARY_POOL, cryptoRandom } from "../canary/prompts";
import { generatedText } from "../recount/recount";
import type { DifrScorer, ScoreItem } from "./scorer";
import { decideDifr, DEFAULT_DIFR_POLICY, fitCalibration, holdoutFalseFail, summarize, type Calibration, type DifrDecision, type DifrPolicy, type MarginSummary } from "./stats";

export interface Deployment {
  name: string;
  /** OpenAI-compatible base URL (vLLM: http://host:8000). */
  url: string;
  engineModel: string;
}

export interface CollectOptions {
  n: number;
  maxTokens?: number;
  temperatures?: number[];
  topP?: number | null;
  /** False for an engine whose sampler the reference cannot reproduce: the seed still goes to the engine, not to scoring. */
  seeded?: boolean;
  rand?: () => number;
  log?: (s: string) => void;
}

/** N seeded requests to a deployment, as the items the reference scores. */
export async function collect(dep: Deployment, tok: PinnedTokenizer, o: CollectOptions): Promise<ScoreItem[]> {
  const rand = o.rand ?? cryptoRandom;
  const temps = o.temperatures ?? [0, 0.6, 0.7, 1.0];
  const items: ScoreItem[] = [];
  for (let i = 0; i < o.n; i++) {
    const prompt = CANARY_POOL[Math.floor(rand() * CANARY_POOL.length)]!;
    const temperature = temps[Math.floor(rand() * temps.length)]!;
    const seed = Math.floor(rand() * 2 ** 31);
    const r = await chatCompletion(`${dep.url.replace(/\/$/, "")}/v1/chat/completions`, {}, { model: dep.engineModel, messages: prompt.messages, max_tokens: o.maxTokens ?? 128, temperature, seed, ...(o.topP ? { top_p: o.topP } : {}) });
    if (!r.ok || !r.assembled) continue;
    const output = tok.encode(generatedText(tok, r.assembled));
    if (!output.length) continue;
    items.push({ prompt_token_ids: tok.promptIds(prompt.messages as never), output_token_ids: output, temperature, top_k: null, top_p: o.topP ?? null, seed: o.seeded === false ? null : seed });
    if (o.log && items.length % 25 === 0) o.log(`${dep.name}: ${items.length}/${o.n}`);
  }
  return items;
}

export async function scoreAll(scorer: DifrScorer, items: ScoreItem[], clip: number, batch = 16): Promise<MarginSummary[]> {
  const out: MarginSummary[] = [];
  for (let i = 0; i < items.length; i += batch) {
    const scored = await scorer.score(items.slice(i, i + batch));
    for (const s of scored) out.push(summarize(s.margins, s.exact, clip));
  }
  return out;
}

export interface CalibrationRun {
  calibration: Calibration;
  holdout: ReturnType<typeof holdoutFalseFail> & { requests: number };
  challengers: { name: string; requests: number; decision: DifrDecision }[];
}

/**
 * Calibration from items collected beforehand (`collect`), so the deployments and the reference never run at the same
 * time: on one machine, one model process at a time.
 */
export async function calibrateFromItems(o: { key: string; honest: ScoreItem[]; challengers: { name: string; items: ScoreItem[] }[]; scorer: DifrScorer; policy?: DifrPolicy; log?: (s: string) => void }): Promise<CalibrationRun> {
  const policy = o.policy ?? DEFAULT_DIFR_POLICY;
  const log = o.log ?? (() => undefined);
  const reference = await o.scorer.health();
  const honest = await scoreAll(o.scorer, o.honest, policy.clip);
  const half = Math.floor(honest.length / 2);
  const calibration = fitCalibration(o.key, honest.slice(0, half), policy.clip, reference);
  const holdout = { ...holdoutFalseFail(calibration, honest.slice(half), policy), requests: honest.length - half };
  log(`calibrated mu ${calibration.mu.toFixed(4)} tau2 ${calibration.tau2.toFixed(4)}; holdout ${holdout.failed}/${holdout.windows} windows failed`);
  const challengers: CalibrationRun["challengers"] = [];
  for (const c of o.challengers) {
    const rows = await scoreAll(o.scorer, c.items, policy.clip);
    const decision = decideDifr(calibration, rows, policy);
    log(`challenger ${c.name}: ${decision.verdict} (z ${decision.z?.toFixed(1)})`);
    challengers.push({ name: c.name, requests: rows.length, decision });
  }
  return { calibration, holdout, challengers };
}

export async function calibrateClass(o: { key: string; honest: Deployment; challengers: Deployment[]; scorer: DifrScorer; tok: PinnedTokenizer; n: number; maxTokens?: number; policy?: DifrPolicy; log?: (s: string) => void }): Promise<CalibrationRun> {
  const policy = o.policy ?? DEFAULT_DIFR_POLICY;
  o.log?.(`collecting ${o.n} honest requests from ${o.honest.name}`);
  const honest = await collect(o.honest, o.tok, { n: o.n, maxTokens: o.maxTokens });
  const challengers = [];
  for (const c of o.challengers) challengers.push({ name: c.name, items: await collect(c, o.tok, { n: policy.minRequests * 2, maxTokens: o.maxTokens }) });
  return calibrateFromItems({ key: o.key, honest, challengers, scorer: o.scorer, policy, log: o.log });
}
