/**
 * A CUSP gateway in one function, for offline tests: wallet sign-in, keys, models, endpoints, generation and chat
 * (streamed or not) answered with a node-signed receipt v1 and a gateway countersignature, the way api/ answers.
 */
import { verifyDetached, countersign, publicKeyOf, randomNonceHex, receiptV1Hash, requestHashV1, responseHashV1, signReceiptV1, type ReceiptV1 } from "@cusp/sdk/receipt-v1";
import { decodeBase58 } from "@cusp/sdk/base58";

const seed = (n: number) => ({ seed: new Uint8Array(32).fill(n) });
export const NODE = seed(11);
export const GATEWAY = seed(12);
export const PROVIDER = publicKeyOf(seed(13));
export const MANIFEST = "ef".repeat(32);
export const KEY = "cusp_sk_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";

export interface FakeGateway {
  fetch: typeof fetch;
  calls: { method: string; path: string; body: unknown; auth: string | null }[];
  signedIn: string[];
}

export function fakeGateway(opts: { tamper?: boolean; answer?: string } = {}): FakeGateway {
  const calls: FakeGateway["calls"] = [];
  const signedIn: string[] = [];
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
        return Response.json({ account: "w", balance: { account: "w", creditsMicro: "2000000", heldMicro: "0", spentMicro: "31", starterGranted: true }, mode: "credits", cluster: "devnet" });
      case "/v1/generation":
        return Response.json({ id: u.searchParams.get("id"), model: "qwen/qwen3-8b", provider: PROVIDER, status: "ok", tier: "signed", cost_micro: "31", usage: { prompt_tokens: 7, completion_tokens: 2, cached_tokens: 0 }, receipt: null, countersignature: null, anchor: null, audit: null, created_at: 0 });
      case "/v1/chat/completions":
        break;
      default:
        return err(404, "not_found_error", "route_not_found", `no route ${u.pathname}`);
    }
    if (!authed) return err(401, "authentication_error", "invalid_api_key", "missing or invalid API key");
    const requestId = "01JFAKE000000000000000000" + String(calls.length).padStart(2, "0");
    const hashed = { model: body.model, messages: body.messages, tools: body.tools ?? null, tool_choice: body.tool_choice ?? null, response_format: body.response_format ?? null, max_tokens: body.max_tokens ?? 512, temperature: body.temperature ?? null, top_p: null, top_k: null, seed: body.seed ?? 99, stop: null };
    const receipt: ReceiptV1 = {
      v: 1, requestId, provider: PROVIDER, signer: publicKeyOf(NODE), model: body.model, manifestRoot: MANIFEST, quantization: "int4", kvCacheDtype: null, engine: "llama.cpp", engineVersion: null, gpuClass: null, servedVia: "self", upstream: null,
      sampling: { temperature: hashed.temperature, top_p: null, top_k: null, max_tokens: hashed.max_tokens, seed: hashed.seed }, requestHash: requestHashV1(hashed),
      responseHash: responseHashV1({ content: opts.tamper ? "something else" : answer, finish_reason: "stop" }),
      promptTokens: 7, completionTokens: 2, cachedTokens: 0, reasoningTokens: 0, finishReason: "stop", ttftMs: 3, latencyMs: 6, servedAt: 1, offerVersion: 1, nonce: randomNonceHex(),
    };
    const cs = countersign(GATEWAY, { requestId, receiptHash: receiptV1Hash(receipt), billedMicro: "31", payer: "w", channel: null, cumulativeMicro: null });
    const cusp = { requestId, provider: PROVIDER, model: body.model, manifestRoot: MANIFEST, tier: "signed", costMicro: "31", receipt: signReceiptV1(NODE, receipt), countersignature: cs };
    if (!body.stream) return Response.json({ id: requestId, object: "chat.completion", created: 1, model: body.model, choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 2 }, cusp });
    const frames = [
      { id: requestId, object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: answer.slice(0, 3) }, finish_reason: null }] },
      { id: requestId, object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: { content: answer.slice(3) }, finish_reason: "stop" }] },
      { id: requestId, object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 }, cusp },
    ];
    return new Response(frames.map((x) => `data: ${JSON.stringify(x)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: f as typeof fetch, calls, signedIn };
}
