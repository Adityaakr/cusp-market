/**
 * A CUSP gateway in one function, for offline tests: wallet sign-in, keys, models, endpoints, generation, the deposit
 * address, and chat (streamed or not) answered with a node-signed receipt v1 and a gateway countersignature, the way
 * api/ answers. A chat with no key gets the 402 price (x402 v2, exact) and is served once it carries a payment whose
 * transfer is signed by the payer; `x402Paid` records each.
 */
import { VersionedTransaction } from "@solana/web3.js";
import { decodeB64Json, encodeB64Json, verifyDetached, countersign, publicKeyOf, randomNonceHex, receiptV1Hash, requestHashV1, responseHashV1, signReceiptV1, type ReceiptV1 } from "@cusp/sdk/receipt-v1";
import { decodeBase58 } from "@cusp/sdk/base58";
import { hasThinkingSwitch, wantsThinkingOff, withThinkingOff } from "@cusp/sdk/thinking";

const seed = (n: number) => ({ seed: new Uint8Array(32).fill(n) });
export const NODE = seed(11);
export const GATEWAY = seed(12);
export const PROVIDER = publicKeyOf(seed(13));
export const MANIFEST = "ef".repeat(32);
export const KEY = "cusp_sk_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";
export const FEE_PAYER = "Bu3fAQeYWEwcfUNgnRh8XVw6YLBk5jd9yQE7kg47quq5";
export const PAY_TO = "EwDHMD6nGU1WpDLcurpMyk4qeMH2z3fXVAPabTsBSPz8";
export const CUSP_USDC = "2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum";
/** The fake's x402 price for any request: micro-USDC per max_tokens token, plus one. */
export const priceFor = (maxTokens: number) => String(maxTokens + 1);

export interface FakeGateway {
  fetch: typeof fetch;
  calls: { method: string; path: string; body: unknown; auth: string | null }[];
  signedIn: string[];
  x402Paid: { payer: string; amount: string }[];
}

export function fakeGateway(opts: { tamper?: boolean; answer?: string } = {}): FakeGateway {
  const calls: FakeGateway["calls"] = [];
  const signedIn: string[] = [];
  const x402Paid: FakeGateway["x402Paid"] = [];
  const served = new Map<string, unknown>();
  const answer = opts.answer ?? "Seven.";
  const f = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(String(url));
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method: init.method ?? "GET", path: u.pathname + u.search, body, auth: headers.authorization ?? null });
    const authed = headers.authorization === `Bearer ${KEY}` || headers.authorization === "Bearer v1.session";
    const err = (status: number, type: string, code: string, message: string) => Response.json({ error: { message, type, code } }, { status });
    switch (u.pathname) {
      case "/v1/models":
        return Response.json({ object: "list", data: [{ id: "qwen/qwen3-8b", object: "model", created: 0, owned_by: "qwen", name: "Qwen3 8B", context_length: 32768, cusp: { licence: "apache-2.0", hf_repo: "Qwen/Qwen3-8B", manifests: [], endpoints: 1, pricing: { prompt: "0.0412", completion: "0.1236", unit: "USDC per 1M tokens" }, tiers: ["signed"], supports: { tools: true, json: true, reasoning: true } } }] });
      case "/v1/models/qwen/qwen3-8b/endpoints":
        return Response.json({ model: "qwen/qwen3-8b", data: [{ provider: PROVIDER, node: publicKeyOf(NODE), name: "cusp-house", operator: "cusp", model: "qwen/qwen3-8b", manifest_root: MANIFEST, quantization: "int4", context_length: 32768, max_output: 8192, supports: { tools: true, json: true, reasoning: true }, status: "active", routable: true, reason: null, tier: "signed", score_bps: 9100, pricing: { prompt: "0.0412", completion: "0.1236", cached: "0.0206", provider_prompt: "0.04", provider_completion: "0.12", unit: "USDC per 1M tokens" }, ttft_p50_ms: 300, tps_p50: 40, capacity: 2, engine: "llama.cpp", gpu_class: null, connected: true, last_seen: 0 }] });
      case "/v1/providers":
        return Response.json({ data: [
          { provider: "OFFLINE1", name: "zz-offline", operator: "independent", status: "probation", chain_status: "registered", nodes: 1, models: ["qwen/qwen3-8b"], community_only: false, connected: false, score_bps: 5000 },
          { provider: PROVIDER, name: "cusp-house", operator: "cusp", status: "active", chain_status: null, nodes: 1, models: ["qwen/qwen3-8b"], community_only: false, connected: true, score_bps: 9100 },
          { provider: "OTHER1", name: "other", operator: "independent", status: "active", chain_status: null, nodes: 1, models: ["google/gemma-4-26b-a4b-it"], community_only: false, connected: true, score_bps: 5000 },
        ] });
      case "/v1/auth/challenge":
        return Response.json({ message: `cusp wants you to sign in with your Solana account:\n${body.wallet}\n\nNonce: x`, token: "t", expiresAt: 0 });
      case "/v1/auth/verify": {
        const wallet = String(body.message).split("\n")[1]!;
        const sig = /^[0-9a-f]{128}$/.test(body.signature) ? body.signature : Buffer.from(decodeBase58(body.signature)).toString("hex");
        if (!verifyDetached(wallet, new TextEncoder().encode(body.message), sig)) return err(401, "authentication_error", "signin_failed", "signature does not match the wallet");
        signedIn.push(wallet);
        return Response.json({ account: wallet, session: "v1.session", expiresAt: 0, balance: { account: wallet, creditsMicro: "2000000", heldMicro: "0", spentMicro: "0", starterGranted: true } });
      }
      case "/v1/keys":
        if (headers.authorization !== "Bearer v1.session") return err(401, "authentication_error", "invalid_api_key", "sign in first");
        return Response.json({ key: KEY, prefix: KEY.slice(0, 14), name: body.name }, { status: 201 });
      case "/v1/account":
        if (!authed) return err(401, "authentication_error", "invalid_api_key", "missing or invalid API key");
        return Response.json({ account: "w", balance: { account: "w", creditsMicro: "2000000", heldMicro: "0", spentMicro: "31", starterGranted: true }, mode: "credits", cluster: "devnet", key: { prefix: KEY.slice(0, 14), name: "agent", daily_cap_micro: "50000", total_cap_micro: "1000", allowed_models: ["qwen/qwen3-8b"], max_price: null, backup_model: null, spent_today_micro: "31", spent_total_micro: "31", daily_left_micro: "49969", total_left_micro: "969" } });
      case "/v1/generation": {
        const id = u.searchParams.get("id")!;
        const c = served.get(id) as { receipt: unknown; countersignature: unknown } | undefined;
        return Response.json({ id, model: "qwen/qwen3-8b", provider: PROVIDER, status: "ok", tier: "signed", cost_micro: "31", usage: { prompt_tokens: 7, completion_tokens: 2, cached_tokens: 0 }, receipt: c?.receipt ?? null, countersignature: c?.countersignature ?? null, anchor: null, audit: null, created_at: 0 });
      }
      case "/v1/credits/deposit":
        return Response.json({ address: PAY_TO, cluster: "devnet", mints: [{ mint: CUSP_USDC, name: "CUSP USDC", decimals: 6, tokenAccount: "ATA" }], minMicro: "1000000", maxMicro: "1000000000" });
      case "/v1/approvals/ap1":
        if (!authed) return err(401, "authentication_error", "invalid_api_key", "missing or invalid API key");
        return Response.json({ id: "ap1", status: "approved", model: "qwen/qwen3-8b", needed_micro: "601" });
      case "/v1/chat/completions":
        break;
      default:
        return err(404, "not_found_error", "route_not_found", `no route ${u.pathname}`);
    }
    let paid: { payer: string; amount: string } | null = null;
    if (!headers.authorization) {
      const amount = priceFor(body.max_tokens ?? 512);
      const offer = { scheme: "exact", network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", amount, asset: CUSP_USDC, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { feePayer: FEE_PAYER, recentBlockhash: "8Pv4ZjQUtqjZSdfdmT4LPxb7EUtBW44D3YCLYrmXkAD7", transactionVersions: [0] } };
      const required = { x402Version: 2, error: "PAYMENT-SIGNATURE header is required", resource: { url: u.href, description: "CUSP inference" }, accepts: [offer] };
      const sigHeader = headers["payment-signature"];
      if (!sigHeader) return Response.json(required, { status: 402, headers: { "payment-required": encodeB64Json(required) } });
      const p = decodeB64Json<{ accepted: { amount: string }; payload: { transaction: string } }>(sigHeader);
      const tx = VersionedTransaction.deserialize(Buffer.from(p.payload.transaction, "base64"));
      const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
      const signer = keys[1]!;
      const signed = verifyDetached(signer, tx.message.serialize(), Buffer.from(tx.signatures[1]!).toString("hex"));
      if (keys[0] !== FEE_PAYER || !signed || p.accepted.amount !== amount) return err(402, "payment_error", "invalid_payment", "payment does not match the offer");
      paid = { payer: signer, amount };
      x402Paid.push(paid);
    } else if (!authed) return err(401, "authentication_error", "invalid_api_key", "missing or invalid API key");
    // The owner's approval threshold (docs/agent-wallets.md), in the fake: a request for exactly 700 tokens needs approval ap1.
    else if (body.max_tokens === 700 && headers["x-cusp-approval"] !== "ap1")
      return Response.json({ error: { type: "permission_error", code: "approval_required", rule: "approval_above_micro", message: "this request may cost up to 0.000601 USDC; above 0.0005 the owner approves first", approval_id: "ap1", threshold_micro: "500", needed_micro: "601", approve_url: "https://cusp.fi/app/agents" } }, { status: 403 });
    const requestId = "01JFAKE000000000000000000" + String(calls.length).padStart(2, "0");
    const messages = wantsThinkingOff(body) && hasThinkingSwitch(body.model) ? withThinkingOff(body.messages) : body.messages;
    const hashed = { model: body.model, messages, tools: body.tools ?? null, tool_choice: body.tool_choice ?? null, response_format: body.response_format ?? null, max_tokens: body.max_tokens ?? 512, temperature: body.temperature ?? null, top_p: null, top_k: null, seed: body.seed ?? 99, stop: null };
    const receipt: ReceiptV1 = {
      v: 1, requestId, provider: PROVIDER, signer: publicKeyOf(NODE), model: body.model, manifestRoot: MANIFEST, quantization: "int4", kvCacheDtype: null, engine: "llama.cpp", engineVersion: null, gpuClass: null, servedVia: "self", upstream: null,
      sampling: { temperature: hashed.temperature, top_p: null, top_k: null, max_tokens: hashed.max_tokens, seed: hashed.seed }, requestHash: requestHashV1(hashed),
      responseHash: responseHashV1({ content: opts.tamper ? "something else" : answer, finish_reason: "stop" }),
      promptTokens: 7, completionTokens: 2, cachedTokens: 0, reasoningTokens: 0, finishReason: "stop", ttftMs: 3, latencyMs: 6, servedAt: 1, offerVersion: 1, nonce: randomNonceHex(),
    };
    const cs = countersign(GATEWAY, { requestId, receiptHash: receiptV1Hash(receipt), billedMicro: "31", payer: "w", channel: null, cumulativeMicro: null });
    const cusp = { requestId, provider: PROVIDER, model: body.model, manifestRoot: MANIFEST, tier: "signed", costMicro: "31", receipt: signReceiptV1(NODE, receipt), countersignature: cs };
    served.set(requestId, cusp);
    const budgetHeaders: Record<string, string> = authed ? { "cusp-request-id": requestId, "cusp-receipt-url": `${u.origin}/v1/generation?id=${requestId}`, "cusp-key-total-left-micro": "969", "cusp-budget-left-micro": "969" } : { "cusp-request-id": requestId, "cusp-receipt-url": `${u.origin}/v1/generation?id=${requestId}` };
    const payHeaders: Record<string, string> = paid ? { "payment-response": encodeB64Json({ success: true, payer: paid.payer, transaction: "5fakeSig", network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", amount: paid.amount }) } : {};
    if (!body.stream) return Response.json({ id: requestId, object: "chat.completion", created: 1, model: body.model, choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 2 }, cusp }, { headers: { ...payHeaders, ...budgetHeaders } });
    const frames = [
      { id: requestId, object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: answer.slice(0, 3) }, finish_reason: null }] },
      { id: requestId, object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: { content: answer.slice(3) }, finish_reason: "stop" }] },
      { id: requestId, object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 }, cusp },
    ];
    return new Response(frames.map((x) => `data: ${JSON.stringify(x)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream", ...budgetHeaders } });
  };
  return { fetch: f as typeof fetch, calls, signedIn, x402Paid };
}
