/**
 * Automated admission (docs/spec.md section 6; report 3.2): the published rule set a new endpoint must pass before
 * it is routed organic traffic. No person approves a listing.
 *
 *  1. health         the node is connected to the gateway
 *  2. offer          the endpoint has an offer, and its manifest is one the catalogue lists for the model
 *  3. streaming      a streamed answer ends with a usage chunk and a receipt that verifies against the bytes relayed
 *  4. non-streaming  the same in a JSON body
 *  5. canary band    temperature-0 canaries stay inside the reference band (binomial test, alpha 1e-3)
 *  6. token parity   every admission answer recounts with the pinned tokenizer within the meter's allowance
 *  7. tool calls     schema accuracy and trigger agreement with the reference (tools.ts), if the endpoint claims tools
 *  8. JSON mode      `response_format: json_object` yields a JSON object, if the endpoint claims JSON
 *  9. throughput     the declared capacity in flight at once (at most 4): every request answers, TTFT and tok/s recorded
 */
import { withFixes } from "../operator";
import type { GatewayClient, ChatResult } from "../api/client";
import type { Check, Report } from "../api/contract";
import { decideBand, DEFAULT_BAND } from "../canary/band";
import { pick } from "../canary/prompts";
import { assertBought } from "../canary/runner";
import { percentile } from "../score/window";
import { reportId, ref, type EndpointInfo, type Verifier } from "../verifier";
import { judgeCase, judgeToolSuite, TOOL_CASES, TOOL_MAX_TOKENS, TOOLS, type CaseResult } from "./tools";

export interface AdmissionOptions {
  /** Canaries for the band check. */
  canaries?: number;
  /** The reference deployment, for tool-call agreement; skipped when absent. */
  referenceChat?: (body: Record<string, unknown>) => Promise<ChatResult>;
  /** Stored tool-call results of the reference, one list per honest way of serving the weights; used instead of `referenceChat`. */
  referenceTools?: CaseResult[][];
  /** Liveness: GET /v1/node/status?signer= on the gateway. */
  health?: (signer: string) => Promise<boolean>;
  alpha?: number;
}

export interface AdmissionResult {
  passed: boolean;
  checks: Check[];
  report: Report & { kind: "admission" };
  throughput: { ttftP90Ms: number | null; tpsP50: number | null };
}

export async function nodeConnected(gateway: GatewayClient, signer: string): Promise<boolean> {
  try {
    const s = await gateway.getJson<{ endpoints?: { connected?: boolean }[]; connected?: boolean }>(`/v1/node/status?signer=${signer}`);
    return s.connected === true || (s.endpoints ?? []).some((e) => e.connected);
  } catch {
    return false;
  }
}

export async function runAdmission(v: Verifier, gateway: GatewayClient, keys: string[], ep: EndpointInfo, listed: string[], o: AdmissionOptions = {}): Promise<AdmissionResult> {
  const checks: Check[] = [];
  const key = () => pick(keys);
  const only = { only: [ep.provider], allow_fallbacks: false };

  const healthy = o.health ? await o.health(ep.signer) : ep.connected;
  checks.push({ name: "health", ok: healthy, detail: healthy ? "connected" : "node not connected to the gateway" });
  checks.push({ name: "offer posted", ok: BigInt(ep.offer.priceOut) > 0n || BigInt(ep.offer.priceIn) > 0n, detail: `in ${ep.offer.priceIn} out ${ep.offer.priceOut} micro-USDC per 1M` });
  checks.push({ name: "manifest listed for model", ok: listed.includes(ep.manifestRoot), detail: ep.manifestRoot });

  // Streaming and non-streaming, both through the canary path so receipts, band and recount are checked.
  const streamed = await v.canary(ep, "admission", { stream: true });
  const plain = await v.canary(ep, "admission", { stream: false });
  for (const [name, run] of [["streaming", streamed], ["non-streaming", plain]] as const) {
    const receiptChecks = run.row.checks.filter((c) => c.name === "response" || c.name === "receipt present" || c.name.startsWith("receipt ") || c.name.startsWith("response hash"));
    const bad = receiptChecks.filter((c) => !c.ok);
    const usage = name === "streaming" ? run.result.usage !== null : true;
    checks.push({ name: `${name} answer and receipt`, ok: bad.length === 0 && usage, detail: bad.length ? bad.map((c) => `${c.name}${c.detail ? ` (${c.detail})` : ""}`).join("; ") : usage ? "receipt verifies against the relayed bytes" : "no usage chunk" });
  }

  // Canary band: the two above plus more, sequentially so the node is not judged under load.
  const n = o.canaries ?? 12;
  const runs = [streamed, plain];
  for (let i = runs.length; i < n; i++) runs.push(await v.canary(ep, "admission"));
  const band = decideBand(runs.filter((r) => r.row.pass).length, runs.length, { ...DEFAULT_BAND, alpha: o.alpha ?? 1e-3 });
  checks.push({ name: "canary band", ok: band.verdict !== "fail", detail: `${band.passes}/${band.n} inside the reference band (p honest = ${band.pHonest.toExponential(2)})` });

  // Token parity on every admission answer.
  const recounted = runs.filter((r) => r.recount && r.recount.recountable);
  const over = recounted.filter((r) => r.recount && r.recount.recountable && !r.recount.usageOk);
  checks.push({ name: "token parity", ok: recounted.length > 0 && over.length <= Math.floor(recounted.length * 0.1), detail: `${over.length} of ${recounted.length} answers billed beyond the pinned-tokenizer recount` });

  if (ep.supports.tools) {
    const cand: CaseResult[] = [];
    const refr: CaseResult[] = [];
    for (const c of TOOL_CASES) {
      const body = { model: ep.model, messages: c.messages, tools: TOOLS, tool_choice: "auto", temperature: 0, max_tokens: TOOL_MAX_TOKENS, stream: true };
      const r = await gateway.chat(key(), { ...body, provider: only });
      assertBought(r);
      cand.push(judgeCase(c, r));
      if (!o.referenceTools && o.referenceChat) refr.push(judgeCase(c, await o.referenceChat(body)));
    }
    const refs = o.referenceTools?.length ? o.referenceTools : [o.referenceChat ? refr : null];
    const suites = refs.map((r) => judgeToolSuite(cand, r));
    for (const c of (suites.find((s) => s.checks.every((x) => x.ok)) ?? suites[0]!).checks) checks.push({ ...c, name: `tools: ${c.name}` });
  }

  if (ep.supports.json) {
    const r = await gateway.chat(key(), { model: ep.model, messages: [{ role: "user", content: "Return a JSON object with keys city and country for the capital of Japan." }], response_format: { type: "json_object" }, temperature: 0, max_tokens: TOOL_MAX_TOKENS, provider: only });
    assertBought(r);
    let ok = false;
    try {
      const j = JSON.parse((r.assembled.content ?? "").trim());
      ok = !!j && typeof j === "object" && !Array.isArray(j);
    } catch {
      ok = false;
    }
    checks.push({ name: "JSON mode", ok, detail: ok ? "valid JSON object" : (r.assembled.content ?? r.error?.message ?? "").slice(0, 120) });
  }

  const conc = Math.max(1, Math.min(4, ep.capacity));
  const burst = await Promise.all(Array.from({ length: conc }, () => v.canary(ep, "admission", { maxTokens: 96 })));
  const answered = burst.filter((b) => b.row.ok).length;
  const ttft = burst.map((b) => b.row.ttftMs).filter((x): x is number => x !== null);
  const tps = burst.map((b) => b.row.tps).filter((x): x is number => x !== null);
  const throughput = { ttftP90Ms: percentile(ttft, 0.9), tpsP50: percentile(tps, 0.5) };
  checks.push({ name: "throughput at declared capacity", ok: answered === conc, detail: `${answered}/${conc} in flight answered; p90 TTFT ${throughput.ttftP90Ms ?? "?"} ms, p50 ${throughput.tpsP50?.toFixed(1) ?? "?"} tok/s` });

  const passed = checks.every((c) => c.ok);
  const at = v.now();
  const report: Report & { kind: "admission" } = { kind: "admission", id: reportId("admission", ep.provider, ep.manifestRoot, at), at, provider: ep.provider, signer: ep.signer, model: ep.model, manifestRoot: ep.manifestRoot, passed, checks: withFixes(checks) };
  v.queue(report);
  if (!passed) {
    v.queue({ kind: "incident", id: reportId("incident", "admission", ep.provider, ep.manifestRoot, at), at, endpoint: ref(ep), severity: "statistical", code: "admission_failed", summary: `admission failed: ${checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`, evidence: { checks } });
  }
  return { passed, checks, report, throughput };
}
