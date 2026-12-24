/**
 * An admission report as the app shows it: checks named and worded for a reader, grouped by what they are about, with
 * the figures worth a headline. The verifier writes the details (verifier/src/admission/suite.ts); a detail this file
 * does not recognise is shown as it came. Pure, so the wording is tested.
 */
import type { AdmissionCheck, ApiAdmission } from "./api-types";
import { perM } from "./format";

export type GroupId = "connection" | "receipts" | "honesty" | "tools" | "output" | "other";

const GROUP_LABEL: Record<GroupId, string> = {
  connection: "Connection and offer",
  receipts: "Receipts",
  honesty: "Honesty",
  tools: "Tools",
  output: "Output and capacity",
  other: "Other checks",
};

export interface CheckView {
  key: string;
  label: string;
  ok: boolean;
  detail?: string;
  fix?: string;
}

export interface CheckGroup {
  id: GroupId;
  label: string;
  checks: CheckView[];
}

export interface ReportView {
  passed: number;
  total: number;
  figures: { label: string; value: string }[];
  failed: CheckView[];
  groups: CheckGroup[];
}

/** "17.0 s" from a second up, "840 ms" below. */
function duration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

const usdPerM = (micro: string) => perM(Number(micro) / 1e6).replace(/^\$(\d+)\.(\d)$/, "$$$1.$20");

/** The chance an honest node does this badly, when it is small enough to say something. */
function honestOdds(p: number): string {
  if (!(p < 0.05)) return "";
  if (p === 0) return "; an honest node would almost never score this low";
  return `; an honest node scores this low about 1 time in ${Math.round(1 / p).toLocaleString("en-US")}`;
}

type Wording = { group: GroupId; label: string; detail?: (d: string, ok: boolean) => string | undefined };

const RECEIPT_OK = (d: string) => (d === "receipt verifies against the relayed bytes" ? "Signed receipt matches the answer delivered" : d === "no usage chunk" ? "The answer ended without token usage" : undefined);

const share = (words: (pct: string) => string) => (d: string) => (/^\d+%$/.test(d) ? words(d) : undefined);

const CHECKS: Record<string, Wording> = {
  health: { group: "connection", label: "Online", detail: (d) => (d === "connected" ? "Connected to the gateway" : d === "node not connected to the gateway" ? "Not connected to the gateway" : undefined) },
  "offer posted": {
    group: "connection",
    label: "Price posted",
    detail: (d) => {
      const m = /^in (\d+) out (\d+) micro-USDC per 1M$/.exec(d);
      return m ? `${usdPerM(m[1]!)} in / ${usdPerM(m[2]!)} out per 1M` : undefined;
    },
  },
  "manifest listed for model": {
    group: "connection",
    label: "Listed build",
    // The detail is the manifest hash, which the card shows, shortened, in its head.
    detail: (d, ok) => (/^[0-9a-f]{64}$/i.test(d) ? (ok ? "The catalogue lists this build for the model" : "The catalogue does not list this build for the model") : undefined),
  },
  "streaming answer and receipt": { group: "receipts", label: "Streaming answer", detail: RECEIPT_OK },
  "non-streaming answer and receipt": { group: "receipts", label: "Non-streaming answer", detail: RECEIPT_OK },
  "canary band": {
    group: "honesty",
    label: "Test prompts",
    detail: (d) => {
      const m = /^(\d+)\/(\d+) inside the reference band \(p honest = ([\d.e+-]+)\)$/.exec(d);
      return m ? `${m[1]} of ${m[2]} answers match the reference${honestOdds(Number(m[3]))}` : undefined;
    },
  },
  "token parity": {
    group: "honesty",
    label: "Token count",
    detail: (d) => {
      const m = /^(\d+) of (\d+) answers billed beyond the pinned-tokenizer recount$/.exec(d);
      if (!m || m[2] === "0") return m ? "No answer could be recounted" : undefined;
      return `${m[1] === "0" ? "None" : m[1]} of ${m[2]} answers billed above CUSP's recount`;
    },
  },
  "tools: tool cases answered": {
    group: "tools",
    label: "Requests answered",
    detail: (d) => {
      const m = /^(\d+)\/(\d+)$/.exec(d);
      return m ? `${m[1]} of ${m[2]} requests with tools` : undefined;
    },
  },
  "tools: tool call schema accuracy": { group: "tools", label: "Valid arguments", detail: (d) => (d === "every call valid" ? "Every call matches its schema" : undefined) },
  "tools: tools triggered when needed": { group: "tools", label: "Calls a tool when needed", detail: share((p) => `In ${p} of the cases that need one`) },
  "tools: no tool calls when not needed": { group: "tools", label: "Holds back when not needed", detail: share((p) => (p === "0%" ? "No needless calls" : `Needless call in ${p} of the cases`)) },
  "tools: trigger agreement with reference": { group: "tools", label: "Agrees with the reference", detail: share((p) => `Same choice in ${p} of the cases`) },
  "JSON mode": { group: "output", label: "JSON mode", detail: (d) => (d === "valid JSON object" ? "Returned a valid JSON object" : undefined) },
  "throughput at declared capacity": {
    group: "output",
    label: "Speed at full capacity",
    detail: (d) => {
      const t = throughput(d);
      return t ? `${t.answered} of ${t.asked} requests at once answered` : undefined;
    },
  },
  // Names the sample data uses.
  offer: { group: "connection", label: "Offer" },
  "receipt-stream": { group: "receipts", label: "Streaming answer" },
  "receipt-json": { group: "receipts", label: "Non-streaming answer" },
  "canary-band": { group: "honesty", label: "Test prompts" },
  "token-parity": { group: "honesty", label: "Token count" },
  "tool-calls": { group: "tools", label: "Tool calls" },
  throughput: { group: "output", label: "Speed at full capacity" },
};

function throughput(d: string) {
  const m = /^(\d+)\/(\d+) in flight answered; p90 TTFT ([\d.]+|\?) ms, p50 ([\d.]+|\?) tok\/s$/.exec(d);
  if (!m) return null;
  return { answered: m[1]!, asked: m[2]!, ttftMs: m[3] === "?" ? null : Number(m[3]), tps: m[4] === "?" ? null : m[4]! };
}

function wordingOf(name: string): Wording {
  return CHECKS[name] ?? { group: name.startsWith("tools: ") ? "tools" : "other", label: name.replace(/^tools: /, "").replace(/^./, (c) => c.toUpperCase()) };
}

export function checkView(c: AdmissionCheck): CheckView {
  const w = wordingOf(c.name);
  return { key: c.name, label: w.label, ok: c.ok, detail: (c.detail && w.detail?.(c.detail, c.ok)) || c.detail || undefined, fix: c.ok ? undefined : c.fix };
}

/** Failed checks come out on their own, to be shown first; the groups hold the ones that passed. */
export function reportView(r: Pick<ApiAdmission, "checks">): ReportView {
  const figures: ReportView["figures"] = [];
  const canary = /^(\d+\/\d+) inside/.exec(r.checks.find((c) => c.name === "canary band")?.detail ?? "");
  if (canary) figures.push({ label: "Test prompts matched", value: canary[1]! });
  const t = throughput(r.checks.find((c) => c.name === "throughput at declared capacity")?.detail ?? "");
  if (t?.tps != null) figures.push({ label: "Median speed", value: `${t.tps} tok/s` });
  if (t?.ttftMs != null) figures.push({ label: "First token, p90", value: duration(t.ttftMs) });

  const groups = (Object.keys(GROUP_LABEL) as GroupId[])
    .map((id) => ({ id, label: GROUP_LABEL[id], checks: r.checks.filter((c) => c.ok && wordingOf(c.name).group === id).map(checkView) }))
    .filter((g) => g.checks.length > 0);
  return { passed: r.checks.filter((c) => c.ok).length, total: r.checks.length, figures, failed: r.checks.filter((c) => !c.ok).map(checkView), groups };
}

/**
 * Groups dealt into at most `n` columns of near-equal height, so a card leaves no empty corner. A group is as tall as
 * its checks plus its label. Few enough groups to try every split; the first best one keeps the reading order.
 */
export function columns(groups: CheckGroup[], n = 3): CheckGroup[][] {
  const count = Math.min(n, groups.length);
  if (count <= 1) return groups.length ? [groups] : [];
  let best: number[] = [];
  let bestSpread = Infinity;
  for (let code = 0; code < count ** groups.length; code++) {
    const at = groups.map((_, i) => Math.floor(code / count ** i) % count);
    const h = Array.from({ length: count }, (_, c) => groups.reduce((s, g, i) => s + (at[i] === c ? g.checks.length + 0.6 : 0), 0));
    if (h.some((x) => x === 0)) continue;
    const spread = h.reduce((s, x) => s + x * x, 0);
    if (spread < bestSpread - 1e-9) {
      best = at;
      bestSpread = spread;
    }
  }
  return Array.from({ length: count }, (_, c) => groups.filter((_, i) => best[i] === c)).sort((a, b) => groups.indexOf(a[0]!) - groups.indexOf(b[0]!));
}
