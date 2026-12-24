/**
 * Everything a provider node sends is untrusted: anyone can dial in with a fresh key. These helpers bound and rebuild
 * what goes into the directory, to buyers and into payouts. Pure, so they are unit tested without Workers.
 */
import { MAX_COMMUNITY_MODELS, type CommunityInfo } from "@cusp/sdk/community";
import type { ErrorFrame, NodeInfo, NodeLoad, NodeModel } from "@cusp/sdk/node-protocol";

/** Models kept per node: the socket attachment holds at most 16 KB. */
export const MAX_NODE_MODELS = 32;
export const MAX_NODE_CAPACITY = 1024;

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length ? v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : null);
/** Text from a node, bounded, without control characters. */
export const cleanText = str;
const int = (v: unknown, lo: number, hi: number, otherwise: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : otherwise);

const num = (v: unknown, hi: number): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(hi, v) : null);

function cleanCommunity(v: unknown, id: string): CommunityInfo | undefined {
  const c = v as Partial<CommunityInfo> | null | undefined;
  if (!c || typeof c !== "object") return undefined;
  const tps = num(c.measured?.tps, 100_000);
  return {
    name: str(c.name, 80)?.trim() || id,
    base: str(c.base, 96),
    architecture: str(c.architecture, 32),
    format: c.format === "mlx" || c.format === "hf" ? c.format : "gguf",
    // A name, never a path from the provider's disk.
    file: str(c.file, 256)?.split(/[\\/]/).pop()?.slice(0, 128) || null,
    sizeBytes: num(c.sizeBytes, Number.MAX_SAFE_INTEGER),
    measured: tps === null ? null : { tps, ttftMs: int(c.measured?.ttftMs, 0, 3_600_000, 0), memMiB: num(c.measured?.memMiB, 100_000_000), at: int(c.measured?.at, 0, Number.MAX_SAFE_INTEGER, 0) },
  };
}

function cleanModel(v: unknown): NodeModel | null {
  const m = v as Partial<NodeModel> | null;
  if (!m || typeof m !== "object") return null;
  const id = str(m.id, 128);
  if (!id || typeof m.manifestRoot !== "string" || !/^[0-9a-f]{64}$/.test(m.manifestRoot)) return null;
  const s = (m.supports ?? {}) as Partial<NodeModel["supports"]>;
  const community = cleanCommunity(m.community, id);
  return {
    id,
    manifestRoot: m.manifestRoot,
    quantization: str(m.quantization, 32) ?? "unknown",
    kvCacheDtype: str(m.kvCacheDtype, 32),
    contextLength: int(m.contextLength, 1, 100_000_000, 1),
    maxOutput: int(m.maxOutput, 1, 100_000_000, 1),
    supports: { tools: s.tools === true, json: s.json === true, reasoning: s.reasoning === true, logprobs: s.logprobs === true },
    ...(community ? { community } : {}),
  };
}

function cleanModels(v: unknown): NodeModel[] {
  let community = 0;
  return (Array.isArray(v) ? v.slice(0, MAX_NODE_MODELS) : []).map(cleanModel).filter((m): m is NodeModel => m !== null && (!m.community || ++community <= MAX_COMMUNITY_MODELS));
}

export function cleanLoad(v: unknown): NodeLoad | undefined {
  const l = v as Partial<NodeLoad> | null | undefined;
  if (!l || typeof l !== "object" || (l.phase !== "loading" && l.phase !== "ready" && l.phase !== "draining")) return undefined;
  return { phase: l.phase, since: int(l.since, 0, Number.MAX_SAFE_INTEGER, 0), coldStartMs: typeof l.coldStartMs === "number" ? int(l.coldStartMs, 0, 86_400_000, 0) : null, pending: cleanModels(l.pending) };
}

/** A node's description, bounded, with unknown fields dropped. */
export function cleanNodeInfo(v: unknown): NodeInfo {
  const n = (v ?? {}) as Partial<NodeInfo>;
  const load = cleanLoad(n.load);
  return {
    version: str(n.version, 32) ?? "unknown",
    engine: str(n.engine, 32) ?? "unknown",
    engineVersion: str(n.engineVersion, 64),
    gpuClass: str(n.gpuClass, 64),
    capacity: int(n.capacity, 0, MAX_NODE_CAPACITY, 1),
    models: cleanModels(n.models),
    ...(load ? { load } : {}),
    ...(Array.isArray(n.features) && n.features.includes("cosign") ? { features: ["cosign"] } : {}),
  };
}

/** Statuses a node may hand to a buyer. Anything else (401, 302, 9999…) would speak for the gateway, so it becomes 502. */
const NODE_STATUSES = new Set([400, 404, 408, 409, 413, 422, 429, 499, 500, 502, 503, 504]);

/** An error frame safe to relay: no engine URLs, file paths or control characters, a known status, a short message. */
export function cleanError(f: ErrorFrame): ErrorFrame {
  const message = (str(f.message, 1000) ?? "the provider node failed")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[address]")
    .replace(/(^|[\s"'(=])(?:\/[\w.@-]+){2,}\/?/g, "$1[path]")
    .slice(0, 300);
  return {
    t: "error",
    id: f.id,
    status: NODE_STATUSES.has(f.status) ? f.status : 502,
    code: typeof f.code === "string" && /^[a-z0-9_]{1,64}$/.test(f.code) ? f.code : "provider_error",
    message,
    retryable: f.retryable === true,
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** Is this the shape the assembler reads? A chunk that is not would throw half-way through. */
export function isChunk(v: unknown): v is Obj {
  if (!isObj(v)) return false;
  if (v.usage !== undefined && v.usage !== null && !isObj(v.usage)) return false;
  if (v.choices === undefined || v.choices === null) return true;
  return (
    Array.isArray(v.choices) &&
    v.choices.every((c) => isObj(c) && (c.delta === undefined || c.delta === null || (isObj(c.delta) && (!Array.isArray(c.delta.tool_calls) || c.delta.tool_calls.every((t) => isObj(t) && (t.function === undefined || t.function === null || isObj(t.function)))))))
  );
}

/**
 * The chunk the buyer sees, rebuilt from known fields. A node cannot add its own: a `cusp` field would pass for the
 * gateway's receipt and an `error` field for the gateway's error.
 */
export function buyerChunk(chunk: Obj, as: { id: string; model: string; created: number }): Obj {
  const text = (o: Obj, d: Obj, k: string) => {
    if (typeof d[k] === "string" || d[k] === null) o[k] = d[k];
  };
  const choices = ((chunk.choices as Obj[] | null | undefined) ?? []).map((c) => {
    const d = (c.delta as Obj | null | undefined) ?? {};
    const delta: Obj = {};
    if (d.role === "assistant") delta.role = "assistant";
    for (const k of ["content", "reasoning_content", "reasoning", "refusal"]) text(delta, d, k);
    if (Array.isArray(d.tool_calls)) {
      delta.tool_calls = (d.tool_calls as Obj[]).map((t) => {
        const fn = t.function as Obj | null | undefined;
        return {
          index: int(t.index, 0, 1023, 0),
          ...(typeof t.id === "string" ? { id: t.id } : {}),
          ...(typeof t.type === "string" ? { type: "function" } : {}),
          ...(fn ? { function: { ...(typeof fn.name === "string" ? { name: fn.name } : {}), ...(typeof fn.arguments === "string" ? { arguments: fn.arguments } : {}) } } : {}),
        };
      });
    }
    return { index: int(c.index, 0, 0, 0), delta, finish_reason: typeof c.finish_reason === "string" ? c.finish_reason.slice(0, 32) : null };
  });
  return { id: as.id, object: "chat.completion.chunk", created: as.created, model: as.model, choices };
}

/** The usage a buyer sees: token counts only. */
export function buyerUsage(u: unknown): Obj | null {
  if (!isObj(u)) return null;
  const n = (v: unknown) => int(v, 0, Number.MAX_SAFE_INTEGER, 0);
  const p = isObj(u.prompt_tokens_details) ? u.prompt_tokens_details : null;
  const c = isObj(u.completion_tokens_details) ? u.completion_tokens_details : null;
  return {
    prompt_tokens: n(u.prompt_tokens),
    completion_tokens: n(u.completion_tokens),
    total_tokens: n(u.prompt_tokens) + n(u.completion_tokens),
    ...(p ? { prompt_tokens_details: { cached_tokens: n(p.cached_tokens) } } : {}),
    ...(c ? { completion_tokens_details: { reasoning_tokens: n(c.reasoning_tokens) } } : {}),
  };
}

/** Most bytes of chunks one request may relay: about 1 KB of JSON per output token, plus room for the first frames. */
export const relayLimit = (maxTokens: number | null | undefined): number => 256 * 1024 + 1024 * (maxTokens ?? 32_768);

/** Token counts a bill can be computed from: whole, not negative, and not absurd. */
export function plausibleUsage(u: { promptTokens: unknown; completionTokens: unknown; cachedTokens: unknown }): boolean {
  return [u.promptTokens, u.completionTokens, u.cachedTokens].every((n) => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= 100_000_000);
}

/**
 * What the provider is owed for a request. The buyer is billed at most the hold, and the usage is the node's own claim,
 * so the provider's share shrinks with the bill: CUSP never owes more for a request than the buyer paid for it.
 */
export function payableShare(share: bigint, total: bigint, billed: bigint): bigint {
  if (billed <= 0n || total <= 0n) return 0n;
  return billed >= total ? share : (share * billed) / total;
}
