/**
 * Compares two runs of the same traffic that differ in one setting.
 *
 * It refuses runs whose traffic differs, because a faster result on easier traffic means nothing, and runs that differ
 * in more than one setting, because the effect could not be attributed. The verdict first rules out a set-up that
 * misses the service target, then picks the cheaper cost per passing reply, and says so when the data cannot tell.
 */
import { passes, type RequestRecord } from "./metrics";
import { format, per1000 } from "./report";
import type { Run } from "./run";
import { bootstrap, mcnemar, percentile, sum, type Interval } from "./stats";

export interface Change {
  field: string;
  from: string;
  to: string;
}

const show = (v: unknown) => (v === undefined ? "(not set)" : typeof v === "object" ? JSON.stringify(v) : String(v));

function diff(a: Record<string, unknown>, b: Record<string, unknown>): Change[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => show(a[k]) !== show(b[k])).map((k) => ({ field: k, from: show(a[k]), to: show(b[k]) }));
}

export const workloadDiff = (a: Run, b: Run): Change[] => diff({ ...a.workload }, { ...b.workload });
export const setupDiff = (a: Run, b: Run): Change[] =>
  diff({ target: a.setup.target, model: a.setup.model, ...a.setup.pins }, { target: b.setup.target, model: b.setup.model, ...b.setup.pins });

export interface Delta {
  name: string;
  a: number | null;
  b: number | null;
  /** 95% interval of b - a. It excludes zero when the change is clear. */
  ci: Interval | null;
  /** Null when there are too few requests to say. */
  clear: boolean | null;
}

export type Verdict = "a" | "b" | "neither" | "unclear";

export interface Comparison {
  a: string;
  b: string;
  changes: Change[];
  minPass: number;
  passShare: { a: number; b: number; onlyA: number; onlyB: number; p: number };
  deltas: Delta[];
  cost: { basis: "hardware" | "billed"; a: number | null; b: number | null; /** b / a */ ratio: number | null; ci: Interval | null } | null;
  verdict: Verdict;
  reason: string;
}

export class NotComparable extends Error {}

export interface CompareOptions {
  /** Share of requests that must pass before a set-up is considered at all. */
  minPass?: number;
  /** Report runs that differ in several settings anyway; the verdict then names no single cause. */
  allowMultiple?: boolean;
}

/**
 * Below this many paired requests a p95 rests on a handful of them, and its interval is too narrow: two runs of an
 * unchanged set-up on 24 requests came out "clear". Such a p95 is shown but not judged.
 */
export const MIN_PAIRS_P95 = 100;

const LATENCIES: [string, (r: RequestRecord) => number | null][] = [
  ["First token", (r) => r.client.ttftMs],
  ["Mean gap", (r) => r.client.meanGapMs],
  ["Last token", (r) => r.client.lastTokenMs],
];

export function compare(a: Run, b: Run, o: CompareOptions = {}): Comparison {
  const minPass = o.minPass ?? 0.9;
  const traffic = workloadDiff(a, b);
  if (traffic.length) throw new NotComparable(`the traffic differs, so the runs cannot be compared: ${traffic.map((c) => `${c.field} (${c.from} against ${c.to})`).join(", ")}`);
  const changes = setupDiff(a, b);
  if (changes.length > 1 && !o.allowMultiple) throw new NotComparable(`${changes.length} settings changed at once (${changes.map((c) => c.field).join(", ")}); change one per run, or pass --allow-multiple`);
  const n = a.requests.length;
  if (n === 0 || n !== b.requests.length) throw new NotComparable("the runs hold different numbers of requests");
  const [ra, rb] = [a.requests, b.requests];

  const pa = ra.map(passes);
  const pb = rb.map(passes);
  const onlyA = pa.filter((x, i) => x && !pb[i]).length;
  const onlyB = pb.filter((x, i) => x && !pa[i]).length;
  const passedA = pa.filter(Boolean).length;
  const passedB = pb.filter(Boolean).length;
  const passShare = { a: passedA / n, b: passedB / n, onlyA, onlyB, p: mcnemar(onlyA, onlyB) };

  // Only requests that finished in both runs: a run must not look faster because its slow requests timed out.
  const both = ra.flatMap((r, i) => (r.outcome === "ok" && rb[i]!.outcome === "ok" ? [i] : []));
  const deltas: Delta[] = [];
  for (const [name, f] of LATENCIES) {
    const pairs = both.map((i) => [f(ra[i]!), f(rb[i]!)] as const).filter((p): p is readonly [number, number] => p[0] !== null && p[1] !== null);
    for (const [label, q] of [["median", 0.5], ["p95", 0.95]] as const) {
      const at = (idx: number[], side: 0 | 1) => percentile(idx.map((i) => pairs[i]![side]), q);
      const every = pairs.map((_, i) => i);
      const ci = bootstrap(pairs.length, (idx) => at(idx, 1)! - at(idx, 0)!);
      deltas.push({ name: `${name}, ${label}`, a: at(every, 0), b: at(every, 1), ci, clear: q > 0.5 && pairs.length < MIN_PAIRS_P95 ? null : !!ci && (ci.lo > 0 || ci.hi < 0) });
    }
  }

  const cost = costOf(a, b, pa, pb);
  const { verdict, reason } = decide(passShare, cost, minPass, a.name, b.name);
  return { a: a.name, b: b.name, changes, minPass, passShare, deltas, cost, verdict, reason };
}

function costOf(a: Run, b: Run, pa: boolean[], pb: boolean[]): Comparison["cost"] {
  const count = (p: boolean[], idx: number[]) => idx.filter((i) => p[i]).length;
  const n = pa.length;
  if (a.summary.hardwareUsd !== null && b.summary.hardwareUsd !== null) {
    const [ca, cb] = [a.summary.hardwareUsd, b.summary.hardwareUsd];
    const stat = (idx: number[]) => {
      const [x, y] = [per1000(ca, count(pa, idx)), per1000(cb, count(pb, idx))];
      return x && y ? y / x : null;
    };
    const [x, y] = [per1000(ca, count(pa, [...pa.keys()])), per1000(cb, count(pb, [...pb.keys()]))];
    return { basis: "hardware", a: x, b: y, ratio: x && y ? y / x : null, ci: bootstrap(n, stat) };
  }
  if (a.summary.billedUsd !== null && b.summary.billedUsd !== null) {
    const spent = (run: Run, idx: number[]) => sum(idx.map((i) => Number(run.requests[i]!.billedMicro ?? 0))) / 1e6;
    const each = (idx: number[]) => [per1000(spent(a, idx), count(pa, idx)), per1000(spent(b, idx), count(pb, idx))] as const;
    const [x, y] = each([...pa.keys()]);
    return { basis: "billed", a: x, b: y, ratio: x && y ? y / x : null, ci: bootstrap(n, (idx) => { const [p, q] = each(idx); return p && q ? q / p : null; }) };
  }
  return null;
}

function decide(p: Comparison["passShare"], cost: Comparison["cost"], minPass: number, a: string, b: string): { verdict: Verdict; reason: string } {
  const need = format.pct(minPass);
  const [okA, okB] = [p.a >= minPass, p.b >= minPass];
  if (!okA && !okB) return { verdict: "neither", reason: `Neither set-up reaches the ${need} pass target, so cost does not matter yet.` };
  if (okA !== okB) return okA ? { verdict: "a", reason: `Only ${a} reaches the ${need} pass target.` } : { verdict: "b", reason: `Only ${b} reaches the ${need} pass target.` };
  if (cost?.ratio != null && cost.ci && (cost.ci.hi < 1 || cost.ci.lo > 1)) {
    const better = cost.ratio < 1 ? "b" : "a";
    const saving = cost.ratio < 1 ? 1 - cost.ratio : 1 - 1 / cost.ratio;
    return { verdict: better, reason: `Both reach the ${need} pass target, and ${better === "b" ? b : a} costs ${format.pct(saving)} less per passing reply (${cost.basis} cost).` };
  }
  if (!cost && p.p < 0.05) return p.b > p.a ? { verdict: "b", reason: `Both reach the ${need} pass target, no cost is known, and ${b} passes more requests.` } : { verdict: "a", reason: `Both reach the ${need} pass target, no cost is known, and ${a} passes more requests.` };
  return { verdict: "unclear", reason: `Both reach the ${need} pass target, and ${cost ? "their cost per passing reply" : "their pass share"} is too close to call on this much traffic.` };
}

export function renderComparison(c: Comparison): string {
  const { ms, pct, usd } = format;
  const range = (ci: Interval | null, f: (v: number) => string) => (ci ? `${f(ci.lo)} to ${f(ci.hi)}` : "not enough data");
  const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "-" : ""}${ms(Math.abs(v))}`;
  const winner = { a: `Use ${c.a}.`, b: `Use ${c.b}.`, neither: "Use neither.", unclear: "No clear winner." }[c.verdict];
  return [
    `## ${c.a} against ${c.b}`,
    "",
    c.changes.length === 0
      ? "Nothing was changed between the runs, so any difference below is noise."
      : c.changes.length === 1
        ? `One change: **${c.changes[0]!.field}**, from \`${c.changes[0]!.from}\` to \`${c.changes[0]!.to}\`.`
        : `${c.changes.length} settings changed at once (${c.changes.map((x) => `${x.field}: \`${x.from}\` to \`${x.to}\``).join("; ")}). The difference cannot be attributed to any one of them.`,
    "",
    `**${winner}** ${c.reason}`,
    "",
    `| | ${c.a} | ${c.b} | Change (95% interval) | Clear? |`,
    "|---|---|---|---|---|",
    `| Requests passed | ${pct(c.passShare.a)} | ${pct(c.passShare.b)} | ${c.passShare.onlyB} gained, ${c.passShare.onlyA} lost (p = ${c.passShare.p.toFixed(3)}) | ${c.passShare.p < 0.05 ? "yes" : "no"} |`,
    ...(c.cost ? [`| Cost per 1,000 passed (${c.cost.basis}) | ${usd(c.cost.a)} | ${usd(c.cost.b)} | ${c.cost.ratio === null ? "not known" : `×${c.cost.ratio.toFixed(3)}`} (${range(c.cost.ci, (v) => `×${v.toFixed(3)}`)}) | ${c.cost.ci && (c.cost.ci.hi < 1 || c.cost.ci.lo > 1) ? "yes" : "no"} |`] : []),
    ...c.deltas.map((d) => `| ${d.name} | ${ms(d.a)} | ${ms(d.b)} | ${d.a === null || d.b === null ? "not known" : signed(d.b - d.a)} (${range(d.ci, signed)}) | ${d.clear === null ? "too few requests" : d.clear ? "yes" : "no"} |`),
    "",
    "Latency covers only requests that finished in both runs. The intervals cover which requests were sampled, not how a server varies from one run to the next. To see that, compare two runs with nothing changed.",
    "",
  ].join("\n");
}
