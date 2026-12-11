/**
 * CUSP provider node. Runs in front of any OpenAI-compatible model server (vLLM, llama.cpp, Ollama, or the local
 * stub) and signs a receipt for every request with the receipt key the provider registered on chain: which model
 * and weights served it, hashes of the request and the response, and the metered tokens.
 *
 * The node sees the request and an opaque request id only: the gateway forwards no buyer, block or channel, so a
 * provider cannot tell a buyer's request from a verifier's probe. Receipts therefore carry no block or channel.
 *
 *   tsx src/provider-node.ts --port 18201 --backend http://127.0.0.1:18101 --provider <provider PDA> \
 *     --receipt-key path/to/receipt-keypair.json --model cusp-stub/llama-3.1-8b-instruct --weights-hash <hex> \
 *     [--decode-tps 20]
 */
import { randomBytes } from "node:crypto";

import { encodeReceipt, HEADERS, requestHash, responseHash, signReceipt, type ServeReceipt } from "@cusp/sdk";
import { loadKeypair, signingKeyOf } from "@cusp/sdk/node";

import { fetchWithTimeout, flags, need, serve } from "./shared/http";
import { generationTimeoutMs } from "./policy";
import { countTokens, promptTokens, STUB_DEFAULT_TOKENS } from "./shared/stub-llm";

const f = flags();
const port = Number(need(f, "port", "NODE_PORT"));
const backend = need(f, "backend", "NODE_BACKEND").replace(/\/$/, "");
const provider = need(f, "provider", "NODE_PROVIDER");
const model = need(f, "model", "NODE_MODEL");
const weightsHash = need(f, "weights-hash", "NODE_WEIGHTS_HASH");
const receiptKey = signingKeyOf(loadKeypair(need(f, "receipt-key", "NODE_RECEIPT_KEY")));
/** This deployment's declared decode rate: the backend gets max_tokens at this rate, with slack, before the node gives up. */
const decodeTps = Number(f["decode-tps"] ?? process.env.NODE_DECODE_TPS ?? 20);
let served = 0;

await serve(
  port,
  "127.0.0.1",
  {
    "GET /health": async () => {
      try {
        const r = await fetchWithTimeout(`${backend}/health`, {}, 2_000);
        return { status: r.ok ? 200 : 503, json: { ok: r.ok, provider, model, weightsHash, served, signer: receiptKey.publicKey.toBase58() } };
      } catch {
        return { status: 503, json: { ok: false, provider, model, error: "backend unreachable" } };
      }
    },
    "POST /v1/chat/completions": async (_req, body) => {
      let r: { model: string; messages: { role: string; content: string }[]; max_tokens?: number; temperature?: number; seed?: number };
      try {
        r = JSON.parse(body);
      } catch {
        return { status: 400, json: { error: { message: "body is not JSON", type: "invalid_request_error" } } };
      }
      const started = Date.now();
      const timeoutMs = generationTimeoutMs(promptTokens(r.messages ?? []), r.max_tokens ?? STUB_DEFAULT_TOKENS, { decodeTps, prefillTps: 2_000 });
      let upstream: Response;
      try {
        upstream = await fetchWithTimeout(`${backend}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body }, timeoutMs);
      } catch (e) {
        return { status: 502, json: { error: { message: `backend unreachable: ${(e as Error).message}`, type: "backend_unavailable" } } };
      }
      const text = await upstream.text();
      // A 4xx is the backend refusing this request (vLLM's 400 for an over-long context, say): pass it through as
      // such, so the gateway does not mistake it for an outage. Only 5xx and transport failures are 502.
      if (upstream.status >= 400 && upstream.status < 500) {
        return { status: upstream.status, json: { error: { message: `backend returned ${upstream.status}: ${text.slice(0, 200)}`, type: "backend_rejected" } } };
      }
      if (!upstream.ok) return { status: 502, json: { error: { message: `backend returned ${upstream.status}: ${text.slice(0, 200)}`, type: "backend_error" } } };
      const completion = JSON.parse(text) as { choices: { message: { content: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
      const content = completion.choices[0]?.message.content ?? "";
      const prompt = completion.usage?.prompt_tokens ?? promptTokens(r.messages);
      const out = completion.usage?.completion_tokens ?? countTokens(content);
      const receipt: ServeReceipt = {
        v: 1,
        provider,
        signer: receiptKey.publicKey.toBase58(),
        block: null,
        channel: null,
        model,
        weightsHash,
        requestHash: requestHash(r),
        responseHash: responseHash(content),
        promptTokens: prompt,
        completionTokens: out,
        totalTokens: prompt + out,
        latencyMs: Date.now() - started,
        servedAt: Date.now(),
        nonce: randomBytes(8).toString("hex"),
      };
      const signed = signReceipt(receiptKey, receipt);
      served++;
      return { headers: { [HEADERS.receipt]: encodeReceipt(signed) }, json: { ...completion, cusp_receipt: signed } };
    },
  },
  "provider-node",
);
console.log(`[provider-node] ${provider.slice(0, 8)}… serving ${model} from ${backend} on http://127.0.0.1:${port}, receipts signed by ${receiptKey.publicKey.toBase58()}`);
