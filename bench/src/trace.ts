/**
 * Traffic traces: which question arrives when, on which shared document. A trace holds references only (question and
 * document ids), so it stays small, and its hash pins the traffic. Two runs are comparable only on the same trace.
 *
 * - `hour` is an ordinary hour: Poisson arrivals, most questions about a few shared documents, and three agent jobs.
 * - `burst` is quiet, then 8 times the rate for 30 s, then quiet again.
 * - `smoke` is a 20 s version of both, for CI and for checking a set-up.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DATA_DIR, HANDBOOK, type LoadedQuality, type Question } from "./quality";
import { rng } from "./stats";

export interface TraceRequest {
  /** Milliseconds after the start of the trace. */
  atMs: number;
  /** Question id in the quality set. */
  q: string;
  /** Document in the system message (a shared prefix), or null. */
  doc: string | null;
  /** Letters that make the user message unique, so only the shared document can be a cache hit. */
  tag: string;
  /** Agent job: its calls arrive together and the job is done when the last one is. */
  job: string | null;
}

export interface Trace {
  v: 1;
  name: string;
  about: string;
  seed: number;
  durationMs: number;
  split: "tune" | "holdout";
  requests: TraceRequest[];
}

export interface Phase {
  seconds: number;
  /** Mean arrivals per second (Poisson). */
  rps: number;
}

export interface TraceSpec {
  name: string;
  about: string;
  seed: number;
  phases: Phase[];
  /** Start of each agent job, in seconds, and how many calls each makes at once. */
  jobs?: { atS: number[]; calls: number };
  /** Share of requests that read a shared document. */
  docShare?: number;
  split?: "tune" | "holdout";
}

export const SPECS: TraceSpec[] = [
  { name: "hour", about: "An ordinary hour: 0.1 requests a second on average, and three 12-call agent jobs.", seed: 101, phases: [{ seconds: 3600, rps: 0.1 }], jobs: { atS: [600, 1800, 3000], calls: 12 } },
  { name: "burst", about: "60 s at 0.5 requests a second, 30 s at 4, then 60 s at 0.5.", seed: 202, phases: [{ seconds: 60, rps: 0.5 }, { seconds: 30, rps: 4 }, { seconds: 60, rps: 0.5 }] },
  { name: "smoke", about: "20 s for CI: quiet, a short burst, quiet, and one 6-call agent job.", seed: 303, phases: [{ seconds: 8, rps: 1.5 }, { seconds: 4, rps: 8 }, { seconds: 8, rps: 1.5 }], jobs: { atS: [15], calls: 6 } },
  { name: "holdout", about: "The held-out questions, one every 2 s on average. Use it only for a final comparison.", seed: 404, phases: [{ seconds: 120, rps: 0.5 }], split: "holdout" },
];

const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";

export function makeTrace(spec: TraceSpec, quality: LoadedQuality): Trace {
  const rand = rng(spec.seed);
  const split = spec.split ?? "tune";
  const pool = quality.set.questions.filter((q) => q.split === split);
  const withDoc = pool.filter((q) => q.doc);
  const alone = pool.filter((q) => !q.doc);
  const docs = [...new Set(withDoc.map((q) => q.doc!))];
  // The first document is read twice as often as the second, and so on: some prefixes are popular and some are rare.
  const weights = docs.map((_, i) => 1 / 2 ** i);
  const total = weights.reduce((a, b) => a + b, 0);
  const pickDoc = () => {
    let r = rand() * total;
    for (let i = 0; i < docs.length; i++) if ((r -= weights[i]!) <= 0) return docs[i]!;
    return docs.at(-1)!;
  };
  const pick = (xs: Question[]) => xs[Math.floor(rand() * xs.length)]!;
  const tag = () => Array.from({ length: 5 }, () => LETTERS[Math.floor(rand() * LETTERS.length)]).join("");
  const requests: TraceRequest[] = [];
  let start = 0;
  for (const p of spec.phases) {
    for (let t = start - Math.log(1 - rand()) / p.rps; t < start + p.seconds; t -= Math.log(1 - rand()) / p.rps) {
      const doc = rand() < (spec.docShare ?? 0.7) ? pickDoc() : null;
      const q = doc ? pick(withDoc.filter((x) => x.doc === doc)) : pick(alone);
      requests.push({ atMs: Math.round(t * 1000), q: q.id, doc, tag: tag(), job: null });
    }
    start += p.seconds;
  }
  for (const [j, atS] of (spec.jobs?.atS ?? []).entries()) {
    for (let i = 0; i < spec.jobs!.calls; i++) requests.push({ atMs: atS * 1000, q: pick(withDoc).id, doc: HANDBOOK, tag: tag(), job: `job-${j + 1}` });
  }
  requests.sort((a, b) => a.atMs - b.atMs);
  return { v: 1, name: spec.name, about: spec.about, seed: spec.seed, durationMs: start * 1000, split, requests };
}

export const traceHash = (t: Trace): string => createHash("sha256").update(JSON.stringify([t.durationMs, t.requests])).digest("hex");

export function loadTrace(nameOrPath: string): Trace {
  const path = /[/\\]|\.json$/.test(nameOrPath) ? nameOrPath : join(DATA_DIR, "traces", `${nameOrPath}.json`);
  const t = JSON.parse(readFileSync(path, "utf8")) as Trace;
  if (t.v !== 1 || !Array.isArray(t.requests)) throw new Error(`${path} is not a v1 trace`);
  return t;
}

/** Keep the part of a trace between two times, in seconds, and start it at zero. */
export function sliceTrace(t: Trace, fromS: number, toS: number): Trace {
  const [a, b] = [fromS * 1000, Math.min(toS * 1000, t.durationMs)];
  if (!(b > a)) throw new Error(`empty trace window ${fromS}-${toS}`);
  return { ...t, name: `${t.name}[${fromS}-${b / 1000}s]`, durationMs: b - a, requests: t.requests.filter((r) => r.atMs >= a && r.atMs < b).map((r) => ({ ...r, atMs: r.atMs - a })) };
}

/** `cold`: caches start empty of this run's text. `warm`: each document is sent once before the clock starts. `none`: no request can reuse another's prefix. */
export type CacheMode = "cold" | "warm" | "none";
export const CACHE_MODES: CacheMode[] = ["cold", "warm", "none"];

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

/**
 * The messages of one request. The salt goes first, because a prefix cache reuses a block only when everything before
 * it matches: a new salt makes the whole prompt new to the engine. Stable text comes before the question.
 */
export function messagesFor(quality: LoadedQuality, r: Pick<TraceRequest, "q" | "doc" | "tag">, salt: string, suffix = ""): ChatMessage[] {
  const q = quality.byId.get(r.q);
  if (!q) throw new Error(`the quality set has no question ${r.q}`);
  const head = `Session ${salt}.`;
  let system = `${head}\nYou answer questions briefly and exactly. Follow the requested answer format.`;
  if (r.doc) {
    const doc = quality.docs.get(r.doc);
    if (!doc) throw new Error(`the quality set has no document ${r.doc}`);
    system = `${head}\nYou answer questions using only the documents below. Follow the requested answer format.\n\n${doc}`;
  }
  return [
    { role: "system", content: system },
    { role: "user", content: `Ticket ${r.tag}.\n${q.question}${suffix ? ` ${suffix}` : ""}` },
  ];
}
