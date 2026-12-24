/** Turns the records of a run into its summary and a readable report. */
import { OUTCOMES, passes, type Outcome, type RequestRecord } from "./metrics";
import type { Run } from "./run";
import { percentile, sum, summarize, type Summary } from "./stats";

export interface CostBasis {
  usdPerHour: number | null;
}

export interface JobSummary {
  jobs: number;
  /** Time from the start of a job to its last reply. Jobs with a call that never finished are left out. */
  doneMs: Summary;
  /** Jobs in which every call passed. */
  allPassed: number;
}

export interface RunSummary {
  requests: number;
  outcomes: Record<Outcome, number>;
  /** Finished replies that are correct, that are on time, and that are both. */
  correct: number;
  onTime: number;
  passed: number;
  /** Passes over every request sent, including the ones that failed or timed out. */
  passShare: number | null;
  /** Passing replies per second of wall time. In an open-loop replay it cannot exceed `offeredRps`. */
  goodputRps: number;
  offeredRps: number;
  /** Latency over finished replies only; read it next to `outcomes`. */
  ttftMs: Summary;
  meanGapMs: Summary;
  p95GapMs: Summary;
  maxGapMs: Summary;
  lastTokenMs: Summary;
  /** The same first token on the gateway's clock and as the node signed it. */
  gatewayTtftMs: Summary;
  nodeTtftMs: Summary;
  queueMs: Summary;
  prefillMs: Summary;
  tokens: { prompt: number; cached: number | null; completion: number; cachedShare: number | null };
  jobs: JobSummary | null;
  /** Receipts checked here and how many passed (gateway runs). */
  receipts: { checked: number; ok: number } | null;
  /** Cost of the whole run, and per 1,000 passing replies: what buyers were billed, and what the hardware cost. */
  billedUsd: number | null;
  billedUsdPer1000: number | null;
  hardwareUsd: number | null;
  hardwareUsdPer1000: number | null;
  /** How late the harness was. Above about 50 ms the harness itself was overloaded. */
  lagP95Ms: number | null;
}

export const per1000 = (usd: number | null, passed: number): number | null => (usd === null || passed === 0 ? null : (1000 * usd) / passed);

export function summarizeRun(rs: RequestRecord[], wallMs: number, cost: CostBasis): RunSummary {
  const ok = rs.filter((r) => r.outcome === "ok");
  const outcomes = Object.fromEntries(OUTCOMES.map((o) => [o, rs.filter((r) => r.outcome === o).length])) as Record<Outcome, number>;
  const col = (f: (r: RequestRecord) => number | null) => summarize(ok.map(f).filter((v): v is number => v !== null));
  const passed = rs.filter(passes).length;
  const withTokens = ok.filter((r) => r.tokens);
  const reported = withTokens.filter((r) => r.tokens!.cached !== null);
  const cached = reported.length ? sum(reported.map((r) => r.tokens!.cached!)) : null;
  const cachedOf = sum(reported.map((r) => r.tokens!.prompt));
  const checked = ok.filter((r) => r.receiptOk !== null);
  const billed = rs.filter((r) => r.billedMicro !== null);
  const billedUsd = billed.length ? Number(billed.reduce((a, r) => a + BigInt(r.billedMicro!), 0n)) / 1e6 : null;
  const hardwareUsd = cost.usdPerHour === null ? null : (cost.usdPerHour * wallMs) / 3_600_000;
  return {
    requests: rs.length,
    outcomes,
    correct: ok.filter((r) => r.correct).length,
    onTime: ok.filter((r) => r.onTime).length,
    passed,
    passShare: rs.length ? passed / rs.length : null,
    goodputRps: wallMs > 0 ? (passed * 1000) / wallMs : 0,
    offeredRps: wallMs > 0 ? (rs.length * 1000) / wallMs : 0,
    ttftMs: col((r) => r.client.ttftMs),
    meanGapMs: col((r) => r.client.meanGapMs),
    p95GapMs: col((r) => r.client.p95GapMs),
    maxGapMs: col((r) => r.client.maxGapMs),
    lastTokenMs: col((r) => r.client.lastTokenMs),
    gatewayTtftMs: col((r) => r.gateway?.ttftMs ?? null),
    nodeTtftMs: col((r) => r.node.ttftMs),
    queueMs: col((r) => r.node.queueMs),
    prefillMs: col((r) => r.node.prefillMs),
    tokens: { prompt: sum(withTokens.map((r) => r.tokens!.prompt)), cached, completion: sum(withTokens.map((r) => r.tokens!.completion)), cachedShare: cached === null || !cachedOf ? null : cached / cachedOf },
    jobs: jobSummary(rs),
    receipts: checked.length ? { checked: checked.length, ok: checked.filter((r) => r.receiptOk).length } : null,
    billedUsd,
    billedUsdPer1000: per1000(billedUsd, passed),
    hardwareUsd,
    hardwareUsdPer1000: per1000(hardwareUsd, passed),
    lagP95Ms: percentile(rs.map((r) => r.lagMs), 0.95),
  };
}

function jobSummary(rs: RequestRecord[]): JobSummary | null {
  const jobs = new Map<string, RequestRecord[]>();
  for (const r of rs) if (r.job) jobs.set(r.job, [...(jobs.get(r.job) ?? []), r]);
  if (!jobs.size) return null;
  const all = [...jobs.values()];
  const finished = all.filter((j) => j.every((r) => r.outcome === "ok"));
  return { jobs: all.length, doneMs: summarize(finished.map((j) => Math.max(...j.map((r) => r.lagMs + r.client.totalMs)))), allPassed: all.filter((j) => j.every(passes)).length };
}

const ms = (v: number | null) => (v === null ? "not reported" : v >= 10_000 ? `${(v / 1000).toFixed(1)} s` : v >= 100 ? `${v.toFixed(0)} ms` : `${v.toFixed(1)} ms`);
const pct = (v: number | null) => (v === null ? "not reported" : `${(100 * v).toFixed(1)}%`);
export const usd = (v: number | null) => (v === null ? "not known" : `$${v >= 1 ? v.toFixed(2) : v.toPrecision(3)}`);
export const format = { ms, pct, usd };

/** Anything that makes the numbers less trustworthy than they look. */
export function warnings(run: Run): string[] {
  const s = run.summary;
  const w: string[] = [];
  if ((s.lagP95Ms ?? 0) > 50) w.push(`The harness sent requests late (p95 ${ms(s.lagP95Ms)}), so the load was not the trace's. Run it on a less busy machine.`);
  if (s.outcomes.rate_limited) w.push(`${s.outcomes.rate_limited} requests hit a rate limit. This measures the limit, not the server.`);
  if (s.receipts && s.receipts.ok < s.receipts.checked) w.push(`${s.receipts.checked - s.receipts.ok} of ${s.receipts.checked} receipts failed their checks.`);
  if (s.tokens.cached === null && s.outcomes.ok > 0) w.push("The engine reported no cached-token counts, so cache hits are unknown.");
  if (s.requests < 100) w.push(`Only ${s.requests} requests: p95 rests on about ${Math.max(1, Math.round(s.requests * 0.05))} of them.`);
  if (Object.values(run.setup.pins).some((v) => /stub/i.test(v))) w.push("The engine is the stub. These numbers test the harness and say nothing about a real model or GPU.");
  return w;
}

export function renderRun(run: Run): string {
  const s = run.summary;
  const row = (name: string, x: Summary) => `| ${name} | ${ms(x.p50)} | ${ms(x.p95)} | ${ms(x.max)} |`;
  const slo = run.workload.slo;
  const target = (name: string, v: number | null) => (v === null ? null : `${name} ≤ ${ms(v)}`);
  const lines = [
    `## ${run.name}`,
    "",
    `Trace \`${run.workload.trace}\`, ${run.workload.cache} cache, against the ${run.setup.target} for \`${run.setup.model}\`. Started ${run.startedAt}.`,
    "",
    ...warnings(run).map((x) => `> ${x}`),
    ...(warnings(run).length ? [""] : []),
    `**${s.passed} of ${s.requests} requests passed (${pct(s.passShare)}).** Goodput ${s.goodputRps.toFixed(2)} passing replies/s, of ${s.offeredRps.toFixed(2)} sent.`,
    "",
    "| | Count |",
    "|---|---|",
    `| Finished | ${s.outcomes.ok} |`,
    `| Finished and correct | ${s.correct} |`,
    `| Finished and on time (${[target("first token", slo.ttftMs), target("mean gap", slo.meanGapMs), target("last token", slo.lastTokenMs)].filter(Boolean).join(", ")}) | ${s.onTime} |`,
    `| Timed out after ${ms(run.workload.timeoutMs)} | ${s.outcomes.timeout} |`,
    `| Refused | ${s.outcomes.rejected} |`,
    `| Rate limited | ${s.outcomes.rate_limited} |`,
    `| Broken | ${s.outcomes.error} |`,
    ...(s.receipts ? [`| Receipts that passed their checks | ${s.receipts.ok} of ${s.receipts.checked} |`] : []),
    "",
    "Latency of finished replies, measured at the client:",
    "",
    "| | Median | p95 | Worst |",
    "|---|---|---|---|",
    row("First token", s.ttftMs),
    ...(s.gatewayTtftMs.n ? [row("First token, on the gateway's clock", s.gatewayTtftMs)] : []),
    ...(s.nodeTtftMs.n ? [row("First token, as the node signed it", s.nodeTtftMs)] : []),
    row("Mean gap between tokens", s.meanGapMs),
    row("Longest gap in a reply", s.maxGapMs),
    row("Last token", s.lastTokenMs),
    ...(s.queueMs.n ? [row("Queue (engine)", s.queueMs)] : []),
    ...(s.prefillMs.n ? [row("Prompt reading (engine)", s.prefillMs)] : []),
    ...(s.jobs ? [row(`Agent job, all calls (${s.jobs.allPassed} of ${s.jobs.jobs} jobs passed whole)`, s.jobs.doneMs)] : []),
    "",
    `Prompt tokens: ${s.tokens.prompt}, of which from cache: ${s.tokens.cached ?? "not reported"} (${pct(s.tokens.cachedShare)}). Output tokens: ${s.tokens.completion}.`,
    ...(run.engine ? [`Engine peaks: KV cache ${pct(run.engine.peakKvUse)}, running ${run.engine.peakRunning ?? "not reported"}, waiting ${run.engine.peakWaiting ?? "not reported"}.`] : []),
    "",
    `Cost per 1,000 passing replies: ${usd(s.billedUsdPer1000)} billed (test USDC), ${usd(s.hardwareUsdPer1000)} hardware${run.cost.usdPerHour === null ? "" : ` at $${run.cost.usdPerHour}/h`}.`,
    ...(Object.keys(run.setup.pins).length ? ["", `Pinned: ${Object.entries(run.setup.pins).map(([k, v]) => `${k}=${v}`).join(", ")}.`] : []),
    "",
  ];
  return lines.join("\n");
}
