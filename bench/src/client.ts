/**
 * A streaming chat client that times the reply where the buyer is. It works against any OpenAI-compatible server and
 * against the CUSP gateway, whose final chunk also carries the signed receipt, which is checked here.
 */
import { receiptV1Hash, verifyCountersignature, verifyReceiptV1, type Countersignature, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";
import { Assembler } from "@cusp/node/src/assemble";
import { sseData } from "@cusp/node/src/engines/sse";

import type { ClientTiming, GatewayTiming, NodeTiming, Outcome, TokenCounts } from "./metrics";
import { percentile } from "./stats";

export interface Target {
  kind: "engine" | "gateway";
  /** Base URL without `/v1`. */
  url: string;
  model: string;
  apiKey?: string;
  /** Gateway only: route to these providers and nowhere else. */
  only?: string[];
}

export interface ChatCall {
  messages: unknown[];
  maxTokens: number;
  seed: number;
  timeoutMs: number;
}

export interface ChatReply {
  outcome: Outcome;
  httpStatus: number | null;
  error: string | null;
  client: ClientTiming;
  node: NodeTiming;
  tokens: TokenCounts | null;
  finishReason: string | null;
  text: string | null;
  billedMicro: string | null;
  provider: string | null;
  requestId: string | null;
  receiptOk: boolean | null;
}

interface GatewayMeta {
  requestId: string;
  provider: string;
  costMicro: string;
  receipt: SignedReceiptV1 | null;
  countersignature: Countersignature | null;
}

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const NO_NODE: NodeTiming = { ttftMs: null, latencyMs: null, queueMs: null, prefillMs: null, decodeMs: null };

export async function chat(target: Target, call: ChatCall): Promise<ChatReply> {
  const asm = new Assembler();
  const arrivals: number[] = [];
  let meta: GatewayMeta | null = null;
  let engineTimings: Record<string, unknown> | null = null;
  let httpStatus: number | null = null;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), call.timeoutMs);
  const started = performance.now();
  const since = () => performance.now() - started;

  const finish = (outcome: Outcome, error: string | null): ChatReply => {
    const totalMs = since();
    const u = asm.usage;
    const tokens = u ? { prompt: u.prompt_tokens ?? 0, completion: u.completion_tokens ?? 0, cached: u.prompt_tokens_details?.cached_tokens ?? null } : null;
    const first = arrivals[0] ?? null;
    const last = arrivals.at(-1) ?? null;
    const gaps = arrivals.slice(1).map((t, i) => t - arrivals[i]!);
    const n = tokens?.completion ?? 0;
    const r = meta?.receipt?.receipt ?? null;
    const a = asm.assembled();
    let receiptOk: boolean | null = null;
    if (target.kind === "gateway" && outcome === "ok") {
      const c = meta?.countersignature ?? null;
      receiptOk =
        !!meta?.receipt &&
        verifyReceiptV1(meta.receipt, { provider: meta.provider, model: target.model, requestId: meta.requestId, response: a }).ok &&
        !!c && verifyCountersignature(c) && c.receiptHash === receiptV1Hash(meta.receipt.receipt) &&
        c.billedMicro === meta.costMicro && !!tokens && tokens.prompt === r!.promptTokens && tokens.completion === r!.completionTokens;
    }
    return {
      outcome,
      httpStatus,
      error,
      client: {
        ttftMs: first,
        meanGapMs: first !== null && last !== null && n > 1 ? (last - first) / (n - 1) : null,
        p95GapMs: percentile(gaps, 0.95),
        maxGapMs: percentile(gaps, 1),
        lastTokenMs: last,
        totalMs,
      },
      node: {
        ...NO_NODE,
        ttftMs: r?.ttftMs ?? null,
        latencyMs: r?.latencyMs ?? null,
        queueMs: numOrNull(engineTimings?.queue_ms),
        prefillMs: numOrNull(engineTimings?.prompt_ms),
        decodeMs: numOrNull(engineTimings?.predicted_ms),
      },
      tokens,
      finishReason: a.finish_reason,
      text: a.content,
      billedMicro: meta?.costMicro ?? null,
      provider: meta?.provider ?? null,
      requestId: meta?.requestId ?? null,
      receiptOk,
    };
  };

  try {
    const res = await fetch(`${target.url.replace(/\/+$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}) },
      body: JSON.stringify({
        model: target.model,
        messages: call.messages,
        max_tokens: call.maxTokens,
        temperature: 0,
        seed: call.seed,
        stream: true,
        stream_options: { include_usage: true },
        // A benchmark measures this model: another one answering would be a wrong number, not a success.
        ...(target.kind === "gateway" ? { fallbacks: false } : {}),
        ...(target.kind === "gateway" && target.only?.length ? { provider: { only: target.only } } : {}),
      }),
      signal: ac.signal,
    });
    httpStatus = res.status;
    if (!res.ok || !res.body) {
      const text = (await res.text()).slice(0, 300);
      return finish(res.status === 429 ? "rate_limited" : "rejected", `HTTP ${res.status} ${text}`);
    }
    let streamError: string | null = null;
    for await (const raw of sseData(res.body)) {
      let c: Record<string, unknown>;
      try {
        c = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (asm.push(c)) arrivals.push(since());
      if (c.error) streamError = JSON.stringify(c.error).slice(0, 300);
      if (c.cusp) meta = c.cusp as GatewayMeta;
      if (c.timings && typeof c.timings === "object") engineTimings = c.timings as Record<string, unknown>;
    }
    if (streamError) return finish("error", streamError);
    if (!asm.finishReason) return finish("error", "the stream ended without a finish reason");
    if (!asm.usage) return finish("error", "no usage in the stream (stream_options.include_usage unsupported?)");
    return finish("ok", null);
  } catch (e) {
    if (ac.signal.aborted) return finish("timeout", `no complete reply within ${call.timeoutMs} ms`);
    return finish("error", String((e as Error).message ?? e).slice(0, 300));
  } finally {
    clearTimeout(timer);
  }
}

/** The gateway's own timing for a request it served; null when it has none or did not answer. */
export async function gatewayTiming(target: Target, requestId: string): Promise<GatewayTiming | null> {
  // The gateway writes the record just after the stream closes, so the newest one can take a moment.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 250));
    try {
      const res = await fetch(`${target.url.replace(/\/+$/, "")}/v1/generation?id=${encodeURIComponent(requestId)}`, { signal: AbortSignal.timeout(5000) });
      if (res.status === 429) return null;
      if (!res.ok) continue;
      const t = ((await res.json()) as { timing?: Record<string, unknown> }).timing;
      if (t && numOrNull(t.total_ms) !== null) return { queueMs: numOrNull(t.queue_ms), ttftMs: numOrNull(t.ttft_ms), totalMs: numOrNull(t.total_ms) };
    } catch {
      /* try again */
    }
  }
  return null;
}
