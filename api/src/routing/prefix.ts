/**
 * Prefix-cache-aware routing keys (docs/spec.md section 10, "Routing"; inference-efficiency spec B).
 *
 * Engines with prefix caching (vLLM's automatic prefix caching, SGLang's radix cache, llama.cpp's prompt cache) skip
 * the prefill of any leading run of tokens they have seen recently. The gateway cannot tokenize in a Worker, so it
 * approximates the engines' block-aligned, order-sensitive keys with characters: the prompt is rendered in the order a
 * chat template lays it out (tools, then each message), cut into blocks of PREFIX_BLOCK_CHARS, and the prefix ending at
 * each indexed depth is hashed. Two prompts share a key at depth d exactly when their first d blocks are identical, so
 * the deepest shared key is a lower bound on the shared prefix.
 *
 * A session key (`prompt_cache_key`, `x-cusp-session` or `user`) goes in the same index at SESSION_DEPTH: multi-turn
 * conversations and an agent's fan-out stay on the node that holds their context.
 */
export const PREFIX_BLOCK_CHARS = 256;
/** Depths, in blocks, whose prefix hashes are indexed: about 64 tokens up to about 16k tokens. */
export const PREFIX_DEPTHS = [1, 2, 4, 8, 16, 32, 64, 128, 256] as const;
/** Rough characters per token for English and code, to turn a matched depth into cached tokens. */
export const CHARS_PER_TOKEN = 4;
/** Depth recorded for a session key, so it outranks any prefix match. */
export const SESSION_DEPTH = 1_000_000;
/** The shortest shared prefix, in blocks, worth holding a fan-out follower for (about 256 tokens). */
export const FANOUT_MIN_BLOCKS = 4;
/** How long an index entry counts as warm on a node. Engines evict under memory pressure; 10 minutes is conservative. */
export const PREFIX_TTL_MS = 10 * 60_000;

export interface PrefixKey {
  depth: number;
  hash: string;
}

const text = (v: unknown): string => (typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v));

/** The prompt as an engine's template would order it: tool definitions, then each message's role, content and tool calls. */
export function promptText(messages: unknown[], tools?: unknown): string {
  let out = Array.isArray(tools) && tools.length ? `tools\n${JSON.stringify(tools)}\n` : "";
  for (const m of messages) {
    const msg = (m ?? {}) as { role?: unknown; name?: unknown; content?: unknown; tool_calls?: unknown; tool_call_id?: unknown };
    out += `${text(msg.role)}${msg.name ? `:${text(msg.name)}` : ""}\n${text(msg.content)}\n`;
    if (msg.tool_calls) out += `${JSON.stringify(msg.tool_calls)}\n`;
    if (msg.tool_call_id) out += `${text(msg.tool_call_id)}\n`;
  }
  return out;
}

async function sha(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  let h = "";
  for (let i = 0; i < 16; i++) h += d[i]!.toString(16).padStart(2, "0");
  return h;
}

/** Hashes of the prompt's prefixes at every indexed depth it fully covers, shallowest first. Scoped to the model. */
export async function prefixKeys(model: string, prompt: string): Promise<PrefixKey[]> {
  const blocks = Math.floor(prompt.length / PREFIX_BLOCK_CHARS);
  const depths = PREFIX_DEPTHS.filter((d) => d <= blocks);
  return Promise.all(depths.map(async (depth) => ({ depth, hash: await sha(`cusp.prefix.v1\n${model}\n${prompt.slice(0, depth * PREFIX_BLOCK_CHARS)}`) })));
}

/** The session key's index entry, scoped to the account and model so one buyer's key never steers another's. */
export async function sessionKey(account: string, model: string, key: string): Promise<PrefixKey> {
  return { depth: SESSION_DEPTH, hash: await sha(`cusp.session.v1\n${account}\n${model}\n${key}`) };
}

/** The session key a request carries, if any: OpenAI's `prompt_cache_key`, then the `x-cusp-session` header, then `user`. */
export function sessionKeyOf(body: Record<string, unknown>, header: string | undefined): string | null {
  for (const v of [body.prompt_cache_key, header, body.user]) if (typeof v === "string" && v.length > 0 && v.length <= 256) return v;
  return null;
}

/** Tokens a node is expected to hold already, from the deepest prefix depth it matched. */
export function cachedTokensFor(depth: number, promptTokens: number): number {
  if (depth >= SESSION_DEPTH) return Math.floor(promptTokens * 0.8);
  return Math.min(promptTokens, Math.floor((depth * PREFIX_BLOCK_CHARS) / CHARS_PER_TOKEN));
}

/**
 * Index lookups that just happened in this isolate, so a burst of fan-out requests that arrives faster than a D1 write
 * still lands together. Bounded; D1 is the source of truth across isolates.
 */
export class RecentPrefixes {
  private readonly map = new Map<string, { signer: string; depth: number; at: number }>();
  constructor(private readonly max = 2_000) {}

  remember(model: string, keys: PrefixKey[], signer: string, now = Date.now()): void {
    for (const k of keys) {
      const id = `${model}|${k.hash}`;
      this.map.delete(id);
      this.map.set(id, { signer, depth: k.depth, at: now });
    }
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }

  /** Deepest matched depth per signer among warm entries. */
  lookup(model: string, keys: PrefixKey[], now = Date.now()): Map<string, number> {
    const out = new Map<string, number>();
    for (const k of keys) {
      const hit = this.map.get(`${model}|${k.hash}`);
      if (hit && now - hit.at < PREFIX_TTL_MS) out.set(hit.signer, Math.max(out.get(hit.signer) ?? 0, hit.depth));
    }
    return out;
  }
}
