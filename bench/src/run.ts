/**
 * Replays one trace against one target and writes a run: what was pinned, every request, and the summary.
 *
 * The replay is open loop: each request is sent at its time in the trace whether or not earlier ones have finished,
 * because real users do not wait for each other. A slow server therefore builds a queue, as it would in service.
 */
import { randomBytes } from "node:crypto";

import { chat, gatewayTiming, type ChatReply, type Target } from "./client";
import { EngineSampler, type EnginePeaks } from "./engine-metrics";
import { meetsSlo, type RequestRecord, type Slo } from "./metrics";
import { grade, type LoadedQuality } from "./quality";
import { summarizeRun, type CostBasis, type RunSummary } from "./report";
import { messagesFor, traceHash, type CacheMode, type Trace } from "./trace";

/** What the traffic was. Runs that differ here are not comparable. */
export interface Workload {
  trace: string;
  traceHash: string;
  qualityHash: string;
  cache: CacheMode;
  slo: Slo;
  timeoutMs: number;
  suffix: string;
}

/** What was tested. A comparison should differ in exactly one of these. */
export interface Setup {
  target: "engine" | "gateway";
  model: string;
  /** Weights, engine, hardware and their settings, as given with `--pin name=value`. */
  pins: Record<string, string>;
}

export interface Run {
  v: 1;
  name: string;
  startedAt: string;
  workload: Workload;
  setup: Setup;
  cost: CostBasis;
  engine: EnginePeaks | null;
  /** Untimed requests that filled the cache before a warm run. */
  primed: number;
  wallMs: number;
  summary: RunSummary;
  requests: RequestRecord[];
}

export interface RunOptions {
  name: string;
  trace: Trace;
  quality: LoadedQuality;
  target: Target;
  cache: CacheMode;
  slo: Slo;
  timeoutMs: number;
  /** Appended to every question, for example "/no_think". */
  suffix?: string;
  pins?: Record<string, string>;
  /** What the hardware costs per hour, in USD; null when only the billed price is known. */
  usdPerHour?: number | null;
  /** Prometheus URL of the engine, to record peak memory and queue. */
  metricsUrl?: string;
  onProgress?: (done: number, total: number) => void;
  /** Fixed salt, for tests only. Two runs with the same salt share a cache. */
  salt?: string;
}

const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
/** Letters only and always the same length, so salts do not change the prompt's size. */
const newSalt = () => [...randomBytes(12)].map((b) => LETTERS[b % LETTERS.length]).join("");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function run(o: RunOptions): Promise<Run> {
  const salt = o.salt ?? newSalt();
  const suffix = o.suffix ?? "";
  const reqs = o.trace.requests;

  let primed = 0;
  if (o.cache === "warm") {
    for (const doc of new Set(reqs.map((r) => r.doc).filter((d): d is string => !!d))) {
      const sample = reqs.find((r) => r.doc === doc)!;
      const r = await chat(o.target, { messages: messagesFor(o.quality, { q: sample.q, doc, tag: "WARMX" }, salt, suffix), maxTokens: 1, seed: 1, timeoutMs: o.timeoutMs });
      if (r.outcome !== "ok") throw new Error(`could not warm the cache with ${doc}: ${r.outcome} ${r.error ?? ""}`);
      primed++;
    }
  }

  const sampler = o.metricsUrl ? new EngineSampler(o.metricsUrl) : null;
  await sampler?.start();
  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  let done = 0;
  const requests = await Promise.all(
    reqs.map(async (r, i): Promise<RequestRecord> => {
      await sleep(r.atMs - (performance.now() - t0));
      const lagMs = Math.max(0, performance.now() - t0 - r.atMs);
      const q = o.quality.byId.get(r.q)!;
      const reply = await chat(o.target, { messages: messagesFor(o.quality, r, o.cache === "none" ? newSalt() : salt, suffix), maxTokens: q.maxTokens, seed: i, timeoutMs: o.timeoutMs });
      o.onProgress?.(++done, reqs.length);
      return record(i, r, lagMs, reply, reply.outcome === "ok" && grade(q.grader, reply.text), o.slo);
    }),
  );
  const wallMs = performance.now() - t0;
  const engine = (await sampler?.stop()) ?? null;
  if (o.target.kind === "gateway") await addGatewayTiming(o.target, requests);
  const cost: CostBasis = { usdPerHour: o.usdPerHour ?? null };
  return {
    v: 1,
    name: o.name,
    startedAt,
    workload: { trace: o.trace.name, traceHash: traceHash(o.trace), qualityHash: o.quality.hash, cache: o.cache, slo: o.slo, timeoutMs: o.timeoutMs, suffix },
    setup: { target: o.target.kind, model: o.target.model, pins: o.pins ?? {} },
    cost,
    engine,
    primed,
    wallMs,
    summary: summarizeRun(requests, wallMs, cost),
    requests,
  };
}

/** Fetched after the clock stops, a few at a time, so it adds no load to what was measured. */
async function addGatewayTiming(target: Target, requests: RequestRecord[]): Promise<void> {
  const todo = requests.filter((r) => r.requestId);
  const worker = async () => {
    for (let r = todo.shift(); r; r = todo.shift()) r.gateway = await gatewayTiming(target, r.requestId!);
  };
  await Promise.all(Array.from({ length: 8 }, worker));
}

function record(i: number, r: Trace["requests"][number], lagMs: number, reply: ChatReply, correct: boolean, slo: Slo): RequestRecord {
  return {
    i,
    atMs: r.atMs,
    lagMs,
    q: r.q,
    doc: r.doc,
    job: r.job,
    outcome: reply.outcome,
    httpStatus: reply.httpStatus,
    error: reply.error,
    client: reply.client,
    node: reply.node,
    gateway: null,
    tokens: reply.tokens,
    finishReason: reply.finishReason,
    reply: reply.text,
    correct,
    onTime: reply.outcome === "ok" && meetsSlo(reply.client, reply.tokens?.completion ?? 0, slo),
    billedMicro: reply.billedMicro,
    provider: reply.provider,
    requestId: reply.requestId,
    receiptOk: reply.receiptOk,
  };
}
