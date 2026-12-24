/**
 * Admission and canary results for this provider (`GET /v1/node/admission?provider=`, docs/spec.md section 10),
 * signed with `x-cusp-auth` by the receipt key like `/v1/node/vouchers`. The verifier runs admission on every new
 * endpoint (health, offer, streaming and non-streaming receipts, the canary band, token parity, tool calls, JSON mode,
 * throughput at the declared capacity) and keeps buying canaries afterwards; the api serves its latest report per
 * model. An unregistered provider gets canaries only, so an operator sees these results before staking.
 *
 * Accepted answers: `{ reports: AdmissionReport[] }`, `{ admission: AdmissionReport | AdmissionReport[] }`, or a bare
 * report or array. 404 means nothing has run yet.
 */
import type { Fetch } from "./engines/types";
import type { KeyFile } from "./keys";
import { signedNodeGet } from "./voucher-pull";

export interface AdmissionCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

/** The verifier's `admission` report (verifier/src/api/contract.ts). */
export interface AdmissionReport {
  kind?: "admission";
  id?: string;
  at: number;
  provider: string;
  signer: string | null;
  model: string;
  manifestRoot: string;
  passed: boolean;
  checks: AdmissionCheck[];
}

/** What `status` keeps: one line per model. */
export interface AdmissionSummary {
  model: string;
  manifestRoot: string;
  passed: boolean;
  at: number;
  failed: string[];
}

function isReport(x: unknown): x is AdmissionReport {
  const r = x as AdmissionReport;
  return !!r && typeof r === "object" && typeof r.model === "string" && typeof r.passed === "boolean" && Array.isArray(r.checks);
}

export function parseAdmission(j: unknown): AdmissionReport[] {
  if (!j) return [];
  const o = j as { reports?: unknown; admission?: unknown };
  const raw = Array.isArray(j) ? j : o.reports !== undefined ? o.reports : o.admission !== undefined ? o.admission : j;
  const list = (Array.isArray(raw) ? raw : [raw]).filter(isReport);
  // Latest per model and manifest.
  const latest = new Map<string, AdmissionReport>();
  for (const r of list) {
    const k = `${r.model}@${r.manifestRoot}`;
    if (!latest.has(k) || latest.get(k)!.at < r.at) latest.set(k, r);
  }
  return [...latest.values()].sort((a, b) => a.model.localeCompare(b.model));
}

export async function pullAdmission(api: string, provider: string, receiptKey: KeyFile, f: Fetch = fetch): Promise<AdmissionReport[]> {
  return parseAdmission(await signedNodeGet(api, "/v1/node/admission", provider, receiptKey, f));
}

export function summarize(reports: AdmissionReport[]): AdmissionSummary[] {
  return reports.map((r) => ({ model: r.model, manifestRoot: r.manifestRoot, passed: r.passed, at: r.at, failed: r.checks.filter((c) => !c.ok).map((c) => c.name) }));
}

/** What to tell the operator about a failed check: the verifier's detail plus a hint for the usual causes. */
export function hintFor(c: AdmissionCheck): string | null {
  const n = c.name.toLowerCase();
  if (n.includes("canary band")) return "answers drift from the reference for this manifest: check the weights (cusp-node init --verify-weights), the quantization and the chat template (llama-server needs --jinja)";
  if (n.includes("token parity")) return "the engine bills more tokens than the pinned tokenizer counts: run the exact tokenizer of the manifest, and do not add a system prompt";
  if (n.includes("receipt")) return "a receipt did not match the bytes relayed: update cusp-node, and do not put a proxy that rewrites the stream between the node and the engine";
  if (n.startsWith("tools")) return "tool calls differ from the reference: enable the engine's tool parser (vLLM --enable-auto-tool-choice --tool-call-parser, llama-server --jinja)";
  if (n.includes("json")) return "JSON mode is not honoured: enable structured output in the engine, or stop declaring json support";
  if (n.includes("throughput") || n.includes("capacity")) return "the node could not serve its declared capacity at once: lower --capacity, or run `cusp-node bench` to set it from a ramp test";
  if (n.includes("health") || n.includes("offer")) return "the endpoint was not reachable or its offer is missing: check `cusp-node status` and `cusp-node offer`";
  return null;
}
