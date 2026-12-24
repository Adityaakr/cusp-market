/**
 * HTTP clients: the CUSP gateway (as a buyer with an API key, and as the verifier with its own key), and a reference
 * engine reached directly over the OpenAI API.
 */
import type { Countersignature, SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { Assembler, sseJson, type ChunkUsage, type ToolCall } from "./assemble";
import { signVerifierRequest, VERIFIER_AUTH_HEADER, type FeedPage, type Report } from "./contract";
import type { Ed25519Seed } from "@cusp/sdk/receipt-v1";

/** The `cusp` object the gateway adds to the final chunk or the body (spec section 4). */
export interface CuspMeta {
  requestId: string;
  provider: string;
  model: string;
  manifestRoot: string;
  tier: string;
  costMicro: string;
  receipt: SignedReceiptV1 | null;
  countersignature: Countersignature | null;
  checks?: { name: string; ok: boolean; detail?: string }[];
}

export interface ChatResult {
  httpStatus: number;
  ok: boolean;
  error: { message: string; code: string | null } | null;
  assembled: { content: string | null; reasoning: string | null; tool_calls: ToolCall[] | null; finish_reason: string | null };
  usage: ChunkUsage | null;
  cusp: CuspMeta | null;
  headers: Record<string, string>;
  /** Wall time from sending to the first output token, and to the end. */
  ttftMs: number | null;
  latencyMs: number;
  /** Completion tokens per second after the first token, from the reported usage. */
  tps: number | null;
}

export async function chatCompletion(url: string, headers: Record<string, string>, body: Record<string, unknown>, timeoutMs = 300_000): Promise<ChatResult> {
  const started = Date.now();
  const asm = new Assembler();
  const stream = body.stream === true;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(stream ? { ...body, stream_options: { include_usage: true } } : body), signal: ac.signal });
    const hdrs: Record<string, string> = {};
    res.headers.forEach((v, k) => (hdrs[k] = v));
    if (!res.ok || !res.body) {
      const text = await res.text();
      let err: { message: string; code: string | null } = { message: text.slice(0, 300), code: null };
      try {
        const j = JSON.parse(text) as { error?: { message?: string; code?: string } };
        if (j.error) err = { message: j.error.message ?? text.slice(0, 300), code: j.error.code ?? null };
      } catch {
        /* not JSON */
      }
      return { httpStatus: res.status, ok: false, error: err, assembled: asm.assembled(), usage: null, cusp: null, headers: hdrs, ttftMs: null, latencyMs: Date.now() - started, tps: null };
    }
    let midError: { message: string; code: string | null } | null = null;
    if (stream) {
      for await (const chunk of sseJson(res.body)) {
        const e = (chunk as { error?: { message?: string; code?: string } }).error;
        if (e) midError = { message: e.message ?? "provider error", code: e.code ?? null };
        asm.push(chunk);
      }
    } else {
      const j = await res.json();
      asm.push(j);
    }
    const latencyMs = Date.now() - started;
    const ttftMs = asm.firstOutputAt === null ? null : asm.firstOutputAt - started;
    const completion = asm.usage?.completion_tokens ?? null;
    const decodeS = ttftMs === null ? null : (latencyMs - ttftMs) / 1000;
    const tps = completion !== null && decodeS !== null && decodeS > 0 && completion > 1 ? (completion - 1) / decodeS : null;
    return { httpStatus: res.status, ok: midError === null, error: midError, assembled: asm.assembled(), usage: asm.usage, cusp: (asm.cusp as CuspMeta) ?? null, headers: hdrs, ttftMs, latencyMs, tps };
  } catch (e) {
    const aborted = ac.signal.aborted;
    return { httpStatus: aborted ? 504 : 599, ok: false, error: { message: (e as Error).message, code: aborted ? "timeout" : "network" }, assembled: asm.assembled(), usage: null, cusp: null, headers: {}, ttftMs: null, latencyMs: Date.now() - started, tps: null };
  } finally {
    clearTimeout(timer);
  }
}

export class GatewayClient {
  constructor(
    readonly baseUrl: string,
    private readonly verifierKey?: Ed25519Seed,
  ) {}

  private url(path: string) {
    return `${this.baseUrl.replace(/\/+$/, "")}${path}`;
  }

  /** A request bought like any buyer's, with an ordinary API key. */
  chat(apiKey: string, body: Record<string, unknown>, timeoutMs?: number): Promise<ChatResult> {
    return chatCompletion(this.url("/v1/chat/completions"), { authorization: `Bearer ${apiKey}` }, body, timeoutMs);
  }

  async getJson<T>(path: string): Promise<T> {
    const r = await fetch(this.url(path));
    if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    return (await r.json()) as T;
  }

  private signed(method: "GET" | "POST", pathWithQuery: string, body = ""): Record<string, string> {
    if (!this.verifierKey) throw new Error("this client has no verifier key");
    return { [VERIFIER_AUTH_HEADER]: signVerifierRequest(this.verifierKey, method, pathWithQuery, body), "content-type": "application/json" };
  }

  async feed(after: string, limit = 500): Promise<FeedPage> {
    const p = `/v1/verifier/feed?after=${encodeURIComponent(after)}&limit=${limit}`;
    const r = await fetch(this.url(p), { headers: this.signed("GET", p) });
    if (!r.ok) throw new Error(`feed: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    return (await r.json()) as FeedPage;
  }

  async postReports(items: Report[]): Promise<{ accepted: number }> {
    const p = "/v1/verifier/reports";
    const body = JSON.stringify({ items });
    const r = await fetch(this.url(p), { method: "POST", headers: this.signed("POST", p, body), body });
    if (!r.ok) throw new Error(`reports: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    return (await r.json()) as { accepted: number };
  }
}

/** A reference engine: an OpenAI-compatible server CUSP runs with the model's pinned weights. */
export class ReferenceEngine {
  constructor(
    readonly url: string,
    /** The engine's own name for the model (llama-server alias, vLLM served name). */
    readonly engineModel: string,
  ) {}

  chat(body: Record<string, unknown>): Promise<ChatResult> {
    return chatCompletion(`${this.url.replace(/\/+$/, "")}/v1/chat/completions`, {}, { ...body, model: this.engineModel, cache_prompt: false });
  }
}
