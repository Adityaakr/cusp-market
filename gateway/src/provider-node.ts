/**
 * CUSP provider node. Runs in front of any OpenAI-compatible model server (vLLM, llama.cpp, Ollama, or the local
 * stub) and signs a receipt for every request with the receipt key the provider registered on chain: which model
 * and weights served it, hashes of the request and the response, and the metered tokens.
 *
 *   tsx src/provider-node.ts --port 18201 --backend http://127.0.0.1:18101 --provider <provider PDA> \
 *     --receipt-key path/to/receipt-keypair.json --model cusp-stub/llama-3.1-8b-instruct --weights-hash <hex>
 */
import { randomBytes } from "node:crypto";

import { encodeReceipt, HEADERS, requestHash, responseHash, signReceipt, type ServeReceipt } from "@cusp/sdk";
import { loadKeypair, signingKeyOf } from "@cusp/sdk/node";

import { fetchWithTimeout, flags, need, serve } from "./shared/http";
import { countTokens, promptTokens } from "./shared/stub-llm";

const f = flags();
const port = Number(need(f, "port", "NODE_PORT"));
const backend = need(f, "backend", "NODE_BACKEND").replace(/\/$/, "");
const provider = need(f, "provider", "NODE_PROVIDER");
const model = need(f, "model", "NODE_MODEL");
const weightsHash = need(f, "weights-hash", "NODE_WEIGHTS_HASH");
const receiptKey = signingKeyOf(loadKeypair(need(f, "receipt-key", "NODE_RECEIPT_KEY")));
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
    "POST /v1/chat/completions": async (req, body) => {
      const r = JSON.parse(body) as { model: string; messages: { role: string; content: string }[]; max_tokens?: number; temperature?: number; seed?: number };
      const started = Date.now();
      let upstream: Response;
      try {
        upstream = await fetchWithTimeout(`${backend}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body }, 30_000);
      } catch (e) {
        return { status: 502, json: { error: { message: `backend unreachable: ${(e as Error).message}`, type: "backend_unavailable" } } };
      }
      const text = await upstream.text();
      if (!upstream.ok) return { status: 502, json: { error: { message: `backend returned ${upstream.status}: ${text.slice(0, 200)}`, type: "backend_error" } } };
      const completion = JSON.parse(text) as { choices: { message: { content: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
      const content = completion.choices[0]?.message.content ?? "";
      const prompt = completion.usage?.prompt_tokens ?? promptTokens(r.messages);
      const out = completion.usage?.completion_tokens ?? countTokens(content);
      const receipt: ServeReceipt = {
        v: 1,
        provider,
        signer: receiptKey.publicKey.toBase58(),
        block: (req.headers["x-cusp-block"] as string | undefined) ?? null,
        channel: (req.headers["x-cusp-channel"] as string | undefined) ?? null,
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
