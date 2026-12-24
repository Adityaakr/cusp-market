/**
 * Buying and judging one canary. The verifier sends it through the public gateway with an ordinary API key drawn at
 * random from its pool, pinned to the endpoint under test with OpenRouter's `provider.only`. The gateway forwards
 * only the hashed request fields to the node, so the node sees a request like any other.
 *
 * A canary passes when the response arrived, the receipt verifies against what the verifier sent and received
 * (signature, provider, manifest, request and response hashes), the manifest is one the catalogue lists for the
 * model, and the output is inside the reference band (band.ts). Every canary is also recounted.
 */
import { createHash } from "node:crypto";

import { requestHashV1, responseHashV1, verifyReceiptV1 } from "@cusp/sdk/receipt-v1";
import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import type { ChatResult, GatewayClient } from "../api/client";
import type { Check, EndpointRef, OfferTerms } from "../api/contract";
import { recount, type RecountResult } from "../recount/recount";
import type { CanaryRow, Store } from "../store";
import { compareOutputs, DEFAULT_BAND, type BandPolicy, type Output } from "./band";
import { CANARY_MAX_TOKENS, CANARY_POOL, cryptoRandom, pick, type CanaryPrompt } from "./prompts";

export interface ReferenceSource {
  /** The reference's temperature-0 output for this request; several when the weights can be served in several honest ways. */
  output(manifestRoot: string, prompt: CanaryPrompt, maxTokens: number): Promise<Output | Output[]>;
}

/** The verifier's own account or key was refused (no credits, rate limit): it says nothing about the provider. */
export class BuyerError extends Error {}

export function assertBought(r: Pick<ChatResult, "ok" | "httpStatus" | "error">): void {
  if (!r.ok && [401, 402, 403, 429].includes(r.httpStatus)) throw new BuyerError(`the verifier could not buy a request: HTTP ${r.httpStatus} ${r.error?.code ?? ""} ${r.error?.message ?? ""}`.trim());
}

/** A reference reached over the OpenAI API, cached in the store by (manifest, prompt, length). */
export function cachedReference(store: Store, engines: Record<string, { chat(body: Record<string, unknown>): Promise<ChatResult> }>): ReferenceSource {
  return {
    async output(manifestRoot, prompt, maxTokens) {
      const key = createHash("sha256").update(JSON.stringify([manifestRoot, prompt.messages, maxTokens])).digest("hex");
      const hit = store.reference(key) as Output | null;
      if (hit) return hit;
      const engine = engines[manifestRoot];
      if (!engine) throw new Error(`no reference engine for manifest ${manifestRoot}`);
      const r = await engine.chat({ messages: prompt.messages, max_tokens: maxTokens, temperature: 0, stream: true });
      if (!r.ok) throw new Error(`reference engine failed: ${r.error?.message}`);
      const out: Output = { content: r.assembled.content, reasoning: r.assembled.reasoning, finish_reason: r.assembled.finish_reason };
      store.putReference(key, out);
      return out;
    },
  };
}

export interface CanaryContext {
  gateway: GatewayClient;
  /** Ordinary API keys of the verifier's buyer accounts. */
  keys: string[];
  reference: ReferenceSource;
  tokenizer: PinnedTokenizer;
  /** Manifest roots the catalogue accepts for each model id. */
  listedManifests: (model: string) => string[];
  /** The endpoint's offer terms, for credit notes on the canary's own recount. */
  offer: OfferTerms;
  store: Store;
  band?: BandPolicy;
  rand?: () => number;
  now?: () => number;
}

export interface CanaryRun {
  row: CanaryRow;
  result: ChatResult;
  recount: RecountResult | null;
}

export async function runCanary(ctx: CanaryContext, endpoint: EndpointRef, purpose: "admission" | "audit", opts: { prompt?: CanaryPrompt; maxTokens?: number; stream?: boolean } = {}): Promise<CanaryRun> {
  const rand = ctx.rand ?? cryptoRandom;
  const band = ctx.band ?? DEFAULT_BAND;
  const prompt = opts.prompt ?? pick(CANARY_POOL, rand);
  const maxTokens = opts.maxTokens ?? pick(CANARY_MAX_TOKENS, rand);
  const stream = opts.stream ?? rand() < 0.7;
  const body = { model: endpoint.model, messages: prompt.messages, max_tokens: maxTokens, temperature: 0, stream, provider: { only: [endpoint.provider], allow_fallbacks: false } };
  const at = (ctx.now ?? Date.now)();
  const [result, ref] = await Promise.all([ctx.gateway.chat(pick(ctx.keys, rand), body), ctx.reference.output(endpoint.manifestRoot, prompt, maxTokens)]);

  assertBought(result);

  const checks: Check[] = [];
  checks.push({ name: "response", ok: result.ok, detail: result.ok ? undefined : `HTTP ${result.httpStatus} ${result.error?.code ?? ""} ${result.error?.message ?? ""}`.trim() });
  const signed = result.cusp?.receipt ?? null;
  checks.push({ name: "receipt present", ok: !!signed });
  let prefixShare: number | null = null;
  let rc: RecountResult | null = null;
  if (signed && result.ok) {
    const r = signed.receipt;
    const v = verifyReceiptV1(signed, {
      provider: endpoint.provider,
      model: endpoint.model,
      manifestRoot: endpoint.manifestRoot,
      requestHash: requestHashV1({ model: endpoint.model, messages: prompt.messages, tools: null, tool_choice: null, response_format: null, max_tokens: maxTokens, temperature: 0, top_p: null, top_k: null, seed: r.sampling.seed, stop: null }),
      response: result.assembled,
    });
    for (const c of v.checks) checks.push({ name: `receipt ${c.name}`, ok: c.ok, detail: c.detail });
    checks.push({ name: "manifest listed for model", ok: ctx.listedManifests(endpoint.model).includes(r.manifestRoot), detail: r.manifestRoot });
    checks.push({ name: "response hash of what arrived", ok: responseHashV1(result.assembled) === r.responseHash });
    const cmp = (Array.isArray(ref) ? ref : [ref]).map((o) => compareOutputs(ctx.tokenizer, o, result.assembled)).reduce((a, b) => (b.prefixShare > a.prefixShare ? b : a));
    prefixShare = cmp.prefixShare;
    checks.push({ name: "reference band", ok: cmp.prefixShare >= band.minPrefixShare, detail: `prefix ${cmp.matched}/${cmp.refTokens} tokens (${cmp.prefixShare.toFixed(3)})${cmp.exact ? ", exact" : ""}` });
    rc = recount(ctx.tokenizer, {
      requestId: r.requestId,
      request: { messages: prompt.messages, tools: null },
      response: result.assembled,
      reported: { prompt: r.promptTokens, completion: r.completionTokens, cached: r.cachedTokens },
      billedMicro: BigInt(result.cusp?.costMicro ?? "0"),
      offer: ctx.offer,
    });
  }
  const ok = result.ok;
  const pass = ok && checks.every((c) => c.ok);
  const requestId = result.cusp?.requestId ?? result.headers["cusp-request-id"] ?? `failed-${at}-${Math.floor(rand() * 1e9)}`;
  const row: CanaryRow = { requestId, at, provider: endpoint.provider, model: endpoint.model, manifestRoot: endpoint.manifestRoot, promptId: prompt.id, maxTokens, purpose, ok, pass, prefixShare, ttftMs: result.ttftMs, tps: result.tps, checks };
  ctx.store.addCanary(row);
  return { row, result, recount: rc };
}
