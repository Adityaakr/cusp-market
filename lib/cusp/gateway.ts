/**
 * CUSP redemption gateway, shared types and the server-side handler.
 *
 * The gateway is an OpenAI-compatible endpoint. A buyer's agent sends a normal
 * chat completion request plus a `cusp` voucher: a payment-channel id, a nonce
 * and the cumulative tokens it authorises, signed by the channel's session key.
 * The gateway checks the voucher, serves the request, and returns a receipt it
 * signs itself. Receipts are what release escrow to the provider.
 *
 * Upstream: set CUSP_GATEWAY_UPSTREAM_URL (an OpenAI-compatible base URL, such
 * as a local model server) and optionally CUSP_GATEWAY_UPSTREAM_KEY and
 * CUSP_GATEWAY_UPSTREAM_MODEL to forward real requests. Without it the gateway
 * returns a simulated completion and says so.
 */
import { base58Encode, estimateTokens, modelDigest, randomHex, receiptMessage, voucherMessage } from "./crypto";
import { serverKey, verifyNative, type ServerKey } from "./ed25519-native";
import type { Receipt } from "./types";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type GatewayVoucher = {
  channelId: string;
  blockId: string;
  providerId: string;
  providerName: string;
  /** Provider's median latency, used to pace simulated responses. */
  providerLatencyMs: number;
  attestation: boolean;
  nonce: number;
  /** Cumulative tokens this voucher authorises on the channel. */
  cumulative: number;
  /** Tokens still unspent under this voucher. */
  budget: number;
  sessionKey: string;
  voucherSignature: string;
};

export type GatewayRequest = {
  model: string;
  messages: ChatMessage[];
  max_tokens?: number;
  cusp: GatewayVoucher;
};

export type GatewayResponse = {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: { index: number; message: { role: "assistant"; content: string }; finish_reason: string }[];
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  cusp_receipt: Receipt;
  cusp_upstream: boolean;
};

let gatewayKey: Promise<ServerKey> | null = null;

/** True when CUSP_GATEWAY_SECRET pins the signing key, so every instance signs with the same key. */
export function gatewayKeyPinned(): boolean {
  return /^[0-9a-f]{64}$/i.test(process.env.CUSP_GATEWAY_SECRET ?? "");
}

function key(): Promise<ServerKey> {
  if (!gatewayKey) {
    const secret = process.env.CUSP_GATEWAY_SECRET;
    gatewayKey = serverKey(gatewayKeyPinned() ? Uint8Array.from(secret!.match(/../g)!.map((h) => parseInt(h, 16))) : null);
  }
  return gatewayKey;
}

export async function gatewayInfo() {
  return {
    gatewayKey: (await key()).address,
    upstream: Boolean(process.env.CUSP_GATEWAY_UPSTREAM_URL),
    receiptVersion: "cusp-receipt:v1",
    voucherVersion: "cusp-voucher:v1",
  };
}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function simulate(model: string, provider: string, prompt: string): string {
  const q = prompt.toLowerCase();
  const topic = prompt.trim().replace(/\s+/g, " ").slice(0, 120);
  if (/\b(hi|hello|hey)\b/.test(q)) {
    return `Hello. This reply was served by ${provider} running ${model}, paid for with a CUSP claim through your payment channel. Ask me anything and every request will come back with a signed delivery receipt.`;
  }
  if (q.includes("cusp") || q.includes("claim") || q.includes("forward")) {
    return `A CUSP claim is a prepaid right to a block of inference: a named model, a token quantity, a delivery month and a minimum throughput. Providers sell blocks in a sealed uniform-price auction, get 30% of the proceeds up front, and the rest is released from escrow as delivery receipts like this one arrive. Missed delivery is refunded and penalised from the provider's bond.`;
  }
  if (q.includes("solana") || q.includes("channel")) {
    return `Payment channels let an agent pay per request without a transaction each time: the channel locks claims once, each request carries a voucher signed by a session key, and the gateway claims receipts onchain in batches. That is how this request was paid for.`;
  }
  return `Here is a response to "${topic}${prompt.length > 120 ? "…" : ""}" from ${model}, served by ${provider}.\n\nThis local gateway simulates the model's text so the demo runs offline. Everything around it is real: your session key signed the voucher, the gateway checked it, metered the tokens and signed the receipt below, and submitting that receipt burns your claims and releases escrow to the provider. Point CUSP_GATEWAY_UPSTREAM_URL at an OpenAI-compatible server to get real completions.`;
}

async function upstream(model: string, messages: ChatMessage[], maxTokens: number) {
  const base = process.env.CUSP_GATEWAY_UPSTREAM_URL!.replace(/\/$/, "");
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(process.env.CUSP_GATEWAY_UPSTREAM_KEY ? { authorization: `Bearer ${process.env.CUSP_GATEWAY_UPSTREAM_KEY}` } : {}),
    },
    body: JSON.stringify({ model: process.env.CUSP_GATEWAY_UPSTREAM_MODEL ?? model, messages, max_tokens: maxTokens }),
  });
  if (!res.ok) throw new GatewayError(`Upstream returned ${res.status}`, 502);
  const json = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  return {
    content: json.choices?.[0]?.message?.content ?? "",
    promptTokens: json.usage?.prompt_tokens,
    completionTokens: json.usage?.completion_tokens,
  };
}

export async function handleGatewayRequest(body: GatewayRequest): Promise<GatewayResponse> {
  const v = body?.cusp;
  if (!v || !body.model || !Array.isArray(body.messages) || body.messages.length === 0) {
    throw new GatewayError("Send model, messages and a cusp voucher");
  }
  if (!(await verifyNative(v.voucherSignature, voucherMessage(v.channelId, v.nonce, v.cumulative), v.sessionKey))) {
    throw new GatewayError("Voucher signature does not match the session key", 401);
  }
  const started = Date.now();
  const maxTokens = Math.max(16, Math.min(body.max_tokens ?? 512, 4096));
  const promptText = body.messages.map((m) => m.content).join("\n");
  const promptEstimate = estimateTokens(promptText);
  if (promptEstimate >= v.budget) throw new GatewayError("The voucher does not cover this prompt", 402);

  const useUpstream = Boolean(process.env.CUSP_GATEWAY_UPSTREAM_URL);
  let content: string;
  let promptTokens = promptEstimate;
  let completionTokens: number;
  if (useUpstream) {
    const out = await upstream(body.model, body.messages, Math.min(maxTokens, v.budget - promptEstimate));
    content = out.content;
    promptTokens = out.promptTokens ?? promptEstimate;
    completionTokens = out.completionTokens ?? estimateTokens(content);
  } else {
    const last = [...body.messages].reverse().find((m) => m.role === "user")?.content ?? "";
    content = simulate(body.model, v.providerName, last);
    completionTokens = estimateTokens(content);
    const pace = Math.min(1600, v.providerLatencyMs * (0.8 + Math.random() * 0.4) + completionTokens * 2);
    await sleep(pace);
  }
  // Meter: never charge past what the voucher authorises.
  const allowedCompletion = Math.max(0, Math.min(completionTokens, maxTokens, v.budget - promptTokens));
  if (allowedCompletion < completionTokens) {
    content = content.slice(0, allowedCompletion * 4);
    completionTokens = allowedCompletion;
  }

  // No output check runs here: real models get none until statistical verification ships, so a receipt never
  // claims one.
  const spotChecked = false;
  const draft = {
    id: `rcp_${randomHex(8)}`,
    channelId: v.channelId,
    blockId: v.blockId,
    model: body.model,
    promptTokens,
    completionTokens,
    nonce: v.nonce,
    cumulative: v.cumulative,
    voucherSignature: v.voucherSignature,
    modelDigest: modelDigest(body.model),
    spotChecked,
    spotCheckPassed: spotChecked ? true : null,
    attested: v.attestation,
  };
  const k = await key();
  const gatewaySignature = base58Encode(await k.sign(receiptMessage(draft)));
  const latencyMs = Date.now() - started;
  const receipt: Receipt = {
    id: draft.id,
    channelId: v.channelId,
    blockId: v.blockId,
    providerId: v.providerId,
    owner: "",
    model: body.model,
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    latencyMs,
    nonce: v.nonce,
    cumulative: v.cumulative,
    voucherSignature: v.voucherSignature,
    gatewaySignature,
    gatewayKey: k.address,
    verification: {
      spotChecked,
      spotCheckPassed: draft.spotCheckPassed,
      attested: v.attestation,
      modelDigest: draft.modelDigest,
    },
    released: 0,
    at: Date.now(),
  };
  return {
    id: `chatcmpl-${randomHex(10)}`,
    object: "chat.completion",
    created: Math.floor(started / 1000),
    model: body.model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
    cusp_receipt: receipt,
    cusp_upstream: useUpstream,
  };
}
