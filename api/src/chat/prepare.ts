/**
 * Normalise an incoming chat request into the exact body forwarded to the node (docs/spec.md section 4): only fields
 * that are part of the receipt's request hash are forwarded, the gateway assigns a seed when the buyer set none, and
 * every request streams internally with usage.
 */
import type { HashedRequest } from "@cusp/sdk/receipt-v1";

import type { CatalogModel } from "../catalog/models";
import { badRequest } from "../errors";
import { estimatePromptTokens } from "../pricing";
import type { ProviderPrefs, RouteNeeds } from "../routing/route";

export const MAX_BODY_BYTES = 1_000_000;

export interface PreparedChat {
  /** The body the node receives; also what `requestHashV1` hashes (minus the stream fields). */
  forward: HashedRequest & { stream: true; stream_options: { include_usage: true } };
  hashed: HashedRequest;
  clientStream: boolean;
  prefs: ProviderPrefs | undefined;
  needs: RouteNeeds;
  promptEstimate: number;
}

const num = (v: unknown, name: string, lo: number, hi: number): number | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) throw badRequest("invalid_parameter", `${name} must be a number between ${lo} and ${hi}`);
  return v;
};

const UNSUPPORTED = ["n", "logit_bias", "functions", "function_call", "audio", "modalities", "prediction"] as const;

export function prepareChat(raw: unknown, model: CatalogModel, seed: number): PreparedChat {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw badRequest("invalid_body", "body must be a JSON object");
  const b = raw as Record<string, unknown>;
  if (!Array.isArray(b.messages) || b.messages.length === 0) throw badRequest("invalid_messages", "messages must be a non-empty array");
  for (const m of b.messages) {
    if (!m || typeof m !== "object" || typeof (m as { role?: unknown }).role !== "string") throw badRequest("invalid_messages", "each message needs a role");
  }
  for (const k of UNSUPPORTED) {
    if (b[k] !== undefined && !(k === "n" && b[k] === 1)) throw badRequest("unsupported_parameter", `${k} is not supported`);
  }
  const maxTokensIn = num(b.max_completion_tokens ?? b.max_tokens, "max_tokens", 1, model.maxOutput);
  const maxTokens = maxTokensIn ?? Math.min(model.defaultMaxTokens, model.maxOutput);
  const seedIn = num(b.seed, "seed", 0, 2 ** 32 - 1);
  const tools = b.tools === undefined || b.tools === null ? null : b.tools;
  if (tools !== null && !Array.isArray(tools)) throw badRequest("invalid_tools", "tools must be an array");
  const responseFormat = b.response_format ?? null;
  const hashed: HashedRequest = {
    model: model.id,
    messages: b.messages,
    tools,
    tool_choice: b.tool_choice ?? null,
    response_format: responseFormat,
    max_tokens: maxTokens,
    temperature: num(b.temperature, "temperature", 0, 2),
    top_p: num(b.top_p, "top_p", 0, 1),
    top_k: num(b.top_k, "top_k", 0, 1000),
    seed: seedIn ?? seed,
    stop: b.stop ?? null,
  };
  const promptEstimate = estimatePromptTokens(b.messages, tools);
  const json = !!responseFormat && typeof responseFormat === "object" && ["json_object", "json_schema"].includes((responseFormat as { type?: string }).type ?? "");
  const prefs = b.provider && typeof b.provider === "object" ? (b.provider as ProviderPrefs) : undefined;
  return {
    forward: { ...hashed, stream: true, stream_options: { include_usage: true } },
    hashed,
    clientStream: b.stream === true,
    prefs,
    needs: { tools: Array.isArray(tools) && tools.length > 0, json, contextNeeded: promptEstimate + maxTokens, maxTokens, maxTokensDefault: maxTokensIn === undefined },
    promptEstimate,
  };
}
