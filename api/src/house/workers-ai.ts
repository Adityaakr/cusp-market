/**
 * The Workers AI reference adapter (docs/spec.md section 12, item 3): a CUSP-operated house node that runs inside the
 * gateway and serves catalogue models through Cloudflare Workers AI. It speaks to ProviderConnection exactly like an
 * outside node does (chunks, then a signed receipt), so the gateway checks, bills and countersigns it the same way.
 *
 * Honest labelling: receipts say `servedVia: "upstream"`, `upstream: "cloudflare-workers-ai"`, `engine: "workers-ai"`.
 * The manifest is the model's original release; Cloudflare does not attest which build of the weights it runs, so the
 * tier is `signed` (CUSP's claim), never more. Allowed only while payments are in test tokens (the Cloudflare terms
 * forbid resale).
 */
import type { NodeInfo, NodeModel } from "@cusp/sdk/node-protocol";
import { publicKeyOf, type Ed25519Seed } from "@cusp/sdk/receipt-v1";

import type { Env, HouseProvider } from "../env";
import { hexSeed, houseProviders } from "../env";

export const WORKERS_AI_UPSTREAM = "cloudflare-workers-ai";

interface AdapterModel {
  upstream: string;
  manifestRoot: string;
  quantization: string;
  /** Workers AI request shape: OpenAI chat completions, or the older `{ messages }` text-generation schema. */
  shape: "openai" | "legacy";
  contextLength: number;
  maxOutput: number;
  supports: NodeModel["supports"];
  /** Upstream-only parameters, such as turning off a thinking mode the catalogue lists as absent. */
  extra?: Record<string, unknown>;
}

/** Catalogue models Workers AI serves. Context and output are capped to keep the free daily allowance useful. */
export const WORKERS_AI_MODELS: Record<string, AdapterModel> = {
  "google/gemma-4-26b-a4b-it": {
    upstream: "@cf/google/gemma-4-26b-a4b-it",
    manifestRoot: "49c12d75d429c62b6d4e072d4ad628f4b78444d39b61acb23969a6a8ec0da541",
    quantization: "bf16",
    shape: "openai",
    contextLength: 32768,
    maxOutput: 4096,
    supports: { tools: true, json: true, reasoning: false, logprobs: false },
    // Workers AI runs Gemma 4 with thinking on, which spends the whole budget on hidden reasoning.
    extra: { chat_template_kwargs: { enable_thinking: false } },
  },
  "openai/gpt-oss-20b": {
    upstream: "@cf/openai/gpt-oss-20b",
    manifestRoot: "8d89d09b590b50dab0b18195a95d65774de2cbf0704f0a0729e2fd36cfe1ff9f",
    quantization: "mxfp4",
    shape: "legacy",
    contextLength: 32768,
    maxOutput: 4096,
    supports: { tools: false, json: false, reasoning: true, logprobs: false },
  },
};

export interface BuiltinNode {
  house: HouseProvider;
  provider: string;
  signer: string;
  key: Ed25519Seed;
  node: NodeInfo;
}

/** The built-in node for this signer, when the AI binding, the house key and a matching house provider are configured. */
export function builtinNode(env: Env, signer?: string): BuiltinNode | null {
  if (!env.AI || !env.HOUSE_AI_KEY) return null;
  const key = hexSeed(env.HOUSE_AI_KEY);
  const pub = publicKeyOf(key);
  if (signer && signer !== pub) return null;
  const house = houseProviders(env).find((h) => h.builtin === "workers-ai" && h.signers.includes(pub));
  if (!house) return null;
  const models: NodeModel[] = Object.entries(WORKERS_AI_MODELS)
    .filter(([id]) => house.offers[id])
    .map(([id, m]) => ({ id, manifestRoot: m.manifestRoot, quantization: m.quantization, kvCacheDtype: null, contextLength: m.contextLength, maxOutput: m.maxOutput, supports: m.supports }));
  return { house, provider: house.provider, signer: pub, key, node: { version: "builtin-1", engine: "workers-ai", engineVersion: null, gpuClass: null, capacity: 8, models } };
}

/** Map the gateway's forwarded body (receipt-hashed fields, `stream: true`) onto the upstream's request shape. */
export function upstreamBody(m: AdapterModel, body: Record<string, unknown>): Record<string, unknown> {
  const pick = (...keys: string[]) => Object.fromEntries(keys.filter((k) => body[k] !== undefined && body[k] !== null).map((k) => [k, body[k]]));
  if (m.shape === "openai") {
    return { ...pick("messages", "tools", "tool_choice", "response_format", "max_tokens", "temperature", "top_p", "seed", "stop"), ...m.extra, stream: true, stream_options: { include_usage: true } };
  }
  return { ...pick("messages", "max_tokens", "temperature", "top_p", "top_k", "seed"), ...m.extra, stream: true };
}

/**
 * Turn one upstream SSE event into OpenAI chunks. The OpenAI shape passes through; the legacy shape
 * (`{ response, usage? }`) becomes a content delta plus, when present, a usage chunk.
 */
export function normalizeEvent(ev: Record<string, unknown>): Record<string, unknown>[] {
  if (Array.isArray(ev.choices)) return [ev];
  const out: Record<string, unknown>[] = [];
  if (typeof ev.response === "string" && ev.response.length) out.push({ choices: [{ index: 0, delta: { content: ev.response } }] });
  const reasoning = ev.reasoning_content ?? ev.reasoning;
  if (typeof reasoning === "string" && reasoning.length) out.push({ choices: [{ index: 0, delta: { reasoning_content: reasoning } }] });
  if (ev.usage && typeof ev.usage === "object") out.push({ choices: [], usage: ev.usage });
  return out;
}

/** Read an SSE byte stream into parsed JSON events. */
export async function* sseEvents(stream: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        yield JSON.parse(data) as Record<string, unknown>;
      } catch {
        /* keep-alive or partial noise */
      }
    }
  }
}
