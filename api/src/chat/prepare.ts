/**
 * Normalise an incoming chat request into the exact body forwarded to the node (docs/spec.md section 4): only fields
 * that are part of the receipt's request hash are forwarded, the gateway assigns a seed when the buyer set none, and
 * every request streams internally with usage.
 *
 * The body is checked with zod but the buyer's own objects are forwarded, not zod's copies: the receipt hashes them.
 */
import type { HashedRequest } from "@cusp/sdk/receipt-v1";
import { hasThinkingSwitch, wantsThinkingOff, withThinkingOff } from "@cusp/sdk/thinking";
import { z } from "zod";

import type { CatalogModel } from "../catalog/models";
import { badRequest } from "../errors";
import { issueText } from "../http";
import { estimatePromptTokens } from "../pricing";
import { TIERS, type ProviderPrefs, type RouteNeeds } from "../routing/route";

export const MAX_BODY_BYTES = 1_000_000;
const MAX_MESSAGES = 4096;
/** Nesting allowed in messages, tools and schemas. Hashing and the engine's grammar compiler both recurse. */
const MAX_DEPTH = 64;

export interface PreparedChat {
  /** The body the node receives; also what `requestHashV1` hashes (minus the stream fields). */
  forward: HashedRequest & { stream: true; stream_options: { include_usage: true } };
  hashed: HashedRequest;
  /** The buyer's messages, and whether it turned thinking off: each model gets the switch only if it has one. */
  buyerMessages: unknown[];
  thinkingOff: boolean;
  clientStream: boolean;
  prefs: ProviderPrefs | undefined;
  needs: RouteNeeds;
  promptEstimate: number;
}

/**
 * Text only. The catalogue serves text models, and an engine given an `image_url` would fetch it from inside the
 * provider's network, so a buyer could reach addresses only the node can see.
 */
const part = z.looseObject({ type: z.enum(["text", "refusal"], "only text parts are supported"), text: z.string().optional(), refusal: z.string().optional() });
const toolCall = z.looseObject({ id: z.string().max(256), type: z.literal("function"), function: z.looseObject({ name: z.string().max(256), arguments: z.string() }) });
const message = z.looseObject({
  role: z.enum(["system", "developer", "user", "assistant", "tool"], "each message needs a role: system, developer, user, assistant or tool"),
  content: z.union([z.string(), z.array(part).max(1024)], "content must be a string or an array of text parts").nullish(),
  tool_calls: z.array(toolCall).max(128).nullish(),
  tool_call_id: z.string().max(256).nullish(),
  name: z.string().max(256).nullish(),
});
const tool = z.looseObject({ type: z.literal("function"), function: z.looseObject({ name: z.string().min(1).max(256), description: z.string().nullish(), parameters: z.record(z.string(), z.unknown()).nullish() }) });

const names = z.array(z.string().max(128)).max(64);
const usd = z.union([z.number(), z.string().regex(/^\d{1,9}(\.\d{1,12})?$/).transform(Number)]).refine((n) => n >= 0, "must not be negative");
const nul = <T>(v: T | null | undefined): T | undefined => v ?? undefined;
const prefsSchema = z.object({
  order: names.nullish().transform(nul),
  only: names.nullish().transform(nul),
  ignore: names.nullish().transform(nul),
  allow_fallbacks: z.boolean().nullish().transform(nul),
  sort: z.enum(["price", "throughput", "latency"]).nullish().transform(nul),
  max_price: z.object({ prompt: usd.optional(), completion: usd.optional() }).nullish().transform(nul),
  quantizations: names.nullish().transform(nul),
  require_parameters: z.boolean().nullish().transform(nul),
  min_tier: z.enum(TIERS).nullish().transform(nul),
  max_ttft_ms: z.number().positive().nullish().transform(nul),
  max_total_ms: z.number().positive().nullish().transform(nul),
  hedge: z.boolean().nullish().transform(nul),
});

const range = (lo: number, hi: number) => z.number(`must be a number between ${lo} and ${hi}`).min(lo, `must be a number between ${lo} and ${hi}`).max(hi, `must be a number between ${lo} and ${hi}`).nullish();
const whole = (lo: number, hi: number) => z.number(`must be a whole number between ${lo} and ${hi}`).int(`must be a whole number between ${lo} and ${hi}`).min(lo, `must be a whole number between ${lo} and ${hi}`).max(hi, `must be a whole number between ${lo} and ${hi}`).nullish();

const chatSchema = (maxOutput: number) =>
  z.looseObject({
    messages: z.array(message, "messages must be a non-empty array").min(1, "messages must be a non-empty array").max(MAX_MESSAGES),
    max_tokens: whole(1, maxOutput),
    max_completion_tokens: whole(1, maxOutput),
    seed: whole(0, 2 ** 32 - 1),
    temperature: range(0, 2),
    top_p: range(0, 1),
    top_k: whole(0, 1000),
    stop: z.union([z.string().max(1024), z.array(z.string().max(1024)).max(16)], "must be a string or up to 16 strings").nullish(),
    stream: z.boolean().nullish(),
    tools: z.array(tool, "tools must be an array").max(256).nullish(),
    tool_choice: z.union([z.enum(["none", "auto", "required"]), z.looseObject({ type: z.literal("function"), function: z.looseObject({ name: z.string().max(256) }) })], "must be none, auto, required or a function").nullish(),
    response_format: z.looseObject({ type: z.enum(["text", "json_object", "json_schema"]), json_schema: z.looseObject({}).nullish() }).nullish(),
    provider: prefsSchema.nullish(),
    // Thinking (docs/spec.md section 9): off appends Qwen3's /no_think switch to the last user message (@cusp/sdk/thinking).
    reasoning: z.looseObject({ effort: z.enum(["none", "minimal", "low", "medium", "high"], "reasoning.effort must be none, minimal, low, medium or high").nullish(), enabled: z.boolean().nullish(), max_tokens: z.number().int().min(0).nullish() }).nullish(),
    reasoning_effort: z.enum(["none", "minimal", "low", "medium", "high"], "reasoning_effort must be none, minimal, low, medium or high").nullish(),
    chat_template_kwargs: z.looseObject({ enable_thinking: z.boolean().nullish() }).nullish(),
  });

function tooDeep(v: unknown, left = MAX_DEPTH): boolean {
  if (v === null || typeof v !== "object") return false;
  if (left === 0) return true;
  for (const x of Array.isArray(v) ? v : Object.values(v)) if (x !== null && typeof x === "object" && tooDeep(x, left - 1)) return true;
  return false;
}

const UNSUPPORTED = ["n", "logit_bias", "functions", "function_call", "audio", "modalities", "prediction"] as const;

/** The error code each field had before; anything else is `invalid_parameter`. */
const codeFor = (field: unknown) => (field === "messages" ? "invalid_messages" : field === "tools" ? "invalid_tools" : "invalid_parameter");

/** What a model is sent: the buyer's messages, with the thinking switch when the buyer turned thinking off and the model has one. */
const messagesFor = (messages: unknown[], off: boolean, model: CatalogModel): unknown[] => (off && hasThinkingSwitch(model.id) ? withThinkingOff(messages) : messages);

/** The same request for another model: its id, and its own `max_tokens` default. Null when it cannot output that many. */
export function retarget(p: PreparedChat, model: CatalogModel): PreparedChat | null {
  if (!p.needs.maxTokensDefault && p.needs.maxTokens > model.maxOutput) return null;
  const maxTokens = p.needs.maxTokensDefault ? Math.min(model.defaultMaxTokens, model.maxOutput) : p.needs.maxTokens;
  const own = { model: model.id, max_tokens: maxTokens, messages: messagesFor(p.buyerMessages, p.thinkingOff, model) };
  return { ...p, forward: { ...p.forward, ...own }, hashed: { ...p.hashed, ...own }, needs: { ...p.needs, maxTokens, contextNeeded: p.promptEstimate + maxTokens } };
}

/** `maxOutput` is the largest `max_tokens` accepted, when the request names several models (routing/models.ts). */
export function prepareChat(raw: unknown, model: CatalogModel, seed: number, maxOutput = model.maxOutput): PreparedChat {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw badRequest("invalid_body", "body must be a JSON object");
  const b = raw as Record<string, unknown>;
  for (const k of UNSUPPORTED) {
    if (b[k] !== undefined && b[k] !== null && !(k === "n" && b[k] === 1)) throw badRequest("unsupported_parameter", `${k} is not supported`);
  }
  // Before zod and before hashing, which both recurse.
  if (tooDeep([b.messages, b.tools, b.response_format, b.tool_choice, b.provider])) throw badRequest("invalid_body", `the body is nested more than ${MAX_DEPTH} levels deep`);
  const parsed = chatSchema(maxOutput).safeParse(b);
  if (!parsed.success) throw badRequest(codeFor(parsed.error.issues[0]?.path[0]), issueText(parsed.error));
  const v = parsed.data;
  const maxTokensIn = v.max_completion_tokens ?? v.max_tokens ?? null;
  const maxTokens = maxTokensIn ?? Math.min(model.defaultMaxTokens, model.maxOutput);
  const thinkingOff = wantsThinkingOff(v);
  const buyerMessages = b.messages as unknown[];
  const messages = messagesFor(buyerMessages, thinkingOff, model);
  const tools = (b.tools as unknown[] | null | undefined) ?? null;
  const hashed: HashedRequest = {
    model: model.id,
    messages,
    tools,
    tool_choice: b.tool_choice ?? null,
    response_format: b.response_format ?? null,
    max_tokens: maxTokens,
    temperature: v.temperature ?? null,
    top_p: v.top_p ?? null,
    top_k: v.top_k ?? null,
    seed: v.seed ?? seed,
    stop: b.stop ?? null,
  };
  const promptEstimate = estimatePromptTokens(messages, tools);
  const json = v.response_format?.type === "json_object" || v.response_format?.type === "json_schema";
  return {
    forward: { ...hashed, stream: true, stream_options: { include_usage: true } },
    hashed,
    buyerMessages,
    thinkingOff,
    clientStream: v.stream === true,
    prefs: v.provider ? (JSON.parse(JSON.stringify(v.provider)) as ProviderPrefs) : undefined,
    needs: { tools: !!tools?.length, json, contextNeeded: promptEstimate + maxTokens, maxTokens, maxTokensDefault: maxTokensIn === null },
    promptEstimate,
  };
}
