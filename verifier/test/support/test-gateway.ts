/**
 * An in-process stand-in for `api/` with the surface the verifier uses (docs/spec.md sections 4, 6 and 10): chat
 * completions with `provider.only`, the `cusp` object and a real receipt v1 signed by each provider's node key,
 * `GET /v1/node/status`, and the verifier contract (`GET /v1/verifier/feed`, `POST /v1/verifier/reports`, both
 * signed with the verifier key). Providers are stub models (stub.ts), optionally dishonest:
 * - `inflate`: reports engine usage times (1 + inflate), rounded up, as a provider padding its bill would;
 * - variant `substitute`: serves another model while signing the listed manifest.
 * Also a reference engine: a plain OpenAI-compatible server of the honest stub.
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { countersign, publicKeyOf, randomNonceHex, receiptV1Hash, requestHashV1, responseHashV1, signReceiptV1, type Ed25519Seed, type ReceiptV1 } from "@cusp/sdk/receipt-v1";
import type { PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

import { PublicKey, Transaction } from "@solana/web3.js";

import { pdas } from "../../src/chain/program";
import { verifyVerifierRequest, VERIFIER_AUTH_HEADER, type FeedRecord, type OfferTerms, type Report } from "../../src/api/contract";
import { buyerCost } from "../../src/pricing";
import { STUB_MODEL, stubGenerate, stubUsage, type Variant } from "./stub";

export interface SimProvider {
  provider: string;
  name: string;
  nodeKey: Ed25519Seed;
  variant: Variant;
  manifestRoot: string;
  inflate?: number;
  /** Test hook: sign a response hash for other text than was relayed. */
  tamperResponse?: boolean;
  capacity?: number;
  /** Off the gateway while true. */
  offline?: boolean;
}

/** A provider as the program holds it, for the loop's tests. */
export interface SimStanding {
  status: string;
  statusAt: number;
  organicRequests: number;
  distinctBuyers: number;
  /** Reason hash of the last status change. */
  reason?: string;
}

export const OFFER: OfferTerms = { priceIn: "50000", priceOut: "150000", priceCached: "25000", version: 1, feeBps: 200, devShareBps: 100, royaltyBps: 0 };

const seedOf = (s: string): Ed25519Seed => ({ seed: new Uint8Array(createHash("sha256").update(s).digest()) });
export const keyFor = seedOf;

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function json(res: ServerResponse, status: number, v: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(v));
}

export interface TestGateway {
  url: string;
  server: Server;
  /** API key to account. */
  keys: Map<string, string>;
  feed: FeedRecord[];
  reports: Map<string, Report>;
  chain: Map<string, SimStanding>;
  /** Answer every completion with this HTTP status, as the gateway does when a buyer has no credits. */
  refuse: { status: number | null };
  close(): Promise<void>;
}

export async function startTestGateway(o: { providers: SimProvider[]; tokenizer: PinnedTokenizer; verifierKeys: string[]; gatewayKey?: Ed25519Seed; offer?: OfferTerms }): Promise<TestGateway> {
  const offer = o.offer ?? OFFER;
  const gatewayKey = o.gatewayKey ?? seedOf("test gateway");
  const keys = new Map<string, string>();
  const feed: FeedRecord[] = [];
  const reports = new Map<string, Report>();
  const chain = new Map<string, SimStanding>(o.providers.map((p) => [p.provider, { status: "registered", statusAt: Date.now(), organicRequests: 0, distinctBuyers: 0 }]));
  const refuse: { status: number | null } = { status: null };
  let seq = 0;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const raw = await body(req);
    try {
      if (req.method === "GET" && url.pathname === "/v1/node/status") return json(res, 200, { connected: o.providers.some((p) => !p.offline && publicKeyOf(p.nodeKey) === url.searchParams.get("signer")) });
      if (req.method === "GET" && url.pathname === "/v1/models") return json(res, 200, { data: [{ id: STUB_MODEL, cusp: { manifests: [{ root: o.tokenizer.manifestRoot }] } }] });
      if (req.method === "GET" && url.pathname === `/v1/models/${STUB_MODEL}/endpoints`)
        return json(res, 200, { model: STUB_MODEL, data: o.providers.map((p) => ({ provider: p.provider, node: publicKeyOf(p.nodeKey), model: STUB_MODEL, manifest_root: p.manifestRoot, supports: {}, status: chain.get(p.provider)!.status === "active" ? "active" : "probation", routable: true, connected: !p.offline, capacity: p.capacity ?? 2, pricing: { provider_prompt: "0.05", provider_completion: "0.15", cached: "0.025" } })) });
      if (url.pathname.startsWith("/v1/verifier/")) {
        const auth = verifyVerifierRequest(req.headers[VERIFIER_AUTH_HEADER] as string | undefined, req.method ?? "GET", url.pathname + url.search, raw, o.verifierKeys);
        if (!auth.ok) return json(res, 401, { error: { message: auth.reason, type: "authentication_error", code: "verifier_auth" } });
        if (req.method === "GET" && url.pathname === "/v1/verifier/feed") {
          const after = url.searchParams.get("after") ?? "";
          const limit = Number(url.searchParams.get("limit") ?? 500);
          const recs = feed.filter((r) => r.cursor > after).slice(0, limit);
          return json(res, 200, { records: recs, next: recs.length ? recs[recs.length - 1]!.cursor : after });
        }
        const standing = /^\/v1\/verifier\/providers\/(.+)$/.exec(url.pathname);
        if (req.method === "GET" && standing) return json(res, 200, { provider: standing[1], ...chain.get(standing[1]!)!, blockhash: "11111111111111111111111111111111" });
        if (req.method === "POST" && url.pathname === "/v1/verifier/status") {
          const { provider, tx } = JSON.parse(raw) as { provider: string; tx: string };
          const [ix, ...rest] = Transaction.from(Buffer.from(tx, "base64")).instructions;
          const status = ["registered", "probation", "active", "suspended"][ix!.data[8]!]!;
          if (rest.length || !ix!.keys[2]!.pubkey.equals(pdas.provider(new PublicKey(provider)))) return json(res, 400, { error: { message: "wrong transaction" } });
          chain.set(provider, { ...chain.get(provider)!, status, statusAt: Date.now(), reason: ix!.data.subarray(9).toString("hex") });
          return json(res, 200, { signature: "sig", status });
        }
        if (req.method === "POST" && url.pathname === "/v1/verifier/reports") {
          const { items } = JSON.parse(raw) as { items: Report[] };
          let accepted = 0;
          for (const it of items) if (!reports.has(it.id)) (reports.set(it.id, it), accepted++);
          return json(res, 200, { accepted });
        }
      }
      if (req.method === "POST" && url.pathname === "/v1/chat/completions") return chat(req, res, raw);
      json(res, 404, { error: { message: "no route", type: "not_found" } });
    } catch (e) {
      json(res, 500, { error: { message: (e as Error).message, type: "server_error" } });
    }
  });

  function chat(req: IncomingMessage, res: ServerResponse, raw: string) {
    if (refuse.status) return json(res, refuse.status, { error: { message: "add credits", type: "payment_required", code: "insufficient_balance" } });
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const account = keys.get(token);
    if (!account) return json(res, 401, { error: { message: "bad key", type: "authentication_error", code: "invalid_api_key" } });
    const b = JSON.parse(raw) as Record<string, unknown> & { provider?: { only?: string[] }; messages: unknown[] };
    const p = b.provider?.only?.length ? o.providers.find((x) => b.provider!.only!.includes(x.provider)) : o.providers[0];
    if (!p) return json(res, 503, { error: { message: "no provider", type: "service_unavailable", code: "no_provider" } });
    const requestId = `req${String(++seq).padStart(8, "0")}`;
    const maxTokens = Number(b.max_tokens ?? 256);
    const hashed = { model: STUB_MODEL, messages: b.messages, tools: (b.tools as unknown[]) ?? null, tool_choice: b.tool_choice ?? null, response_format: b.response_format ?? null, max_tokens: maxTokens, temperature: (b.temperature as number) ?? null, top_p: null, top_k: null, seed: 1234 + seq, stop: null };
    const out = stubGenerate(p.variant, b.messages, maxTokens);
    const content = out.words.join(" ");
    const usage = stubUsage(o.tokenizer, b.messages, out);
    const inf = (n: number) => (p.inflate ? Math.ceil(n * (1 + p.inflate)) : n);
    const assembled = { content, reasoning: null, tool_calls: null, finish_reason: out.finish };
    const receipt: ReceiptV1 = {
      v: 1, requestId, provider: p.provider, signer: publicKeyOf(p.nodeKey), model: STUB_MODEL, manifestRoot: p.manifestRoot, quantization: "int4", kvCacheDtype: null, engine: "llama.cpp", engineVersion: "stub", gpuClass: "test",
      servedVia: "self", upstream: null, sampling: { temperature: hashed.temperature, top_p: null, top_k: null, max_tokens: maxTokens, seed: hashed.seed },
      requestHash: requestHashV1(hashed), responseHash: responseHashV1(p.tamperResponse ? { ...assembled, content: "tampered" } : assembled),
      promptTokens: inf(usage.prompt), completionTokens: inf(usage.completion), cachedTokens: 0, reasoningTokens: 0, finishReason: out.finish,
      ttftMs: 40, latencyMs: 40 + 20 * usage.completion, servedAt: Date.now(), offerVersion: 1, nonce: randomNonceHex(),
    };
    const signed = signReceiptV1(p.nodeKey, receipt);
    const price = { priceIn: BigInt(offer.priceIn), priceOut: BigInt(offer.priceOut), priceCached: BigInt(offer.priceCached) };
    const u = { promptTokens: receipt.promptTokens, completionTokens: receipt.completionTokens, cachedTokens: 0 };
    const cost = buyerCost(u, price, offer).total;
    const cs = countersign(gatewayKey, { requestId, receiptHash: receiptV1Hash(receipt), billedMicro: cost.toString(), payer: account, channel: null, cumulativeMicro: null });
    const cusp = { requestId, provider: p.provider, model: STUB_MODEL, manifestRoot: p.manifestRoot, tier: "signed", costMicro: cost.toString(), receipt: signed, countersignature: cs };
    feed.push({
      cursor: String(seq).padStart(12, "0"), requestId, ts: Date.now(), buyer: createHash("sha256").update(account).digest("hex"), provider: p.provider, signer: receipt.signer, model: STUB_MODEL, manifestRoot: p.manifestRoot,
      status: "ok", errorStatus: null, belowCapacity: null, billedMicro: cost.toString(), offer,
      request: { messages: b.messages, tools: hashed.tools, tool_choice: hashed.tool_choice, response_format: hashed.response_format, max_tokens: maxTokens, temperature: hashed.temperature, top_p: null, top_k: null, seed: hashed.seed, stop: null },
      response: assembled, receipt: signed, countersignature: cs,
    });
    const usageOut = { prompt_tokens: receipt.promptTokens, completion_tokens: receipt.completionTokens, total_tokens: receipt.promptTokens + receipt.completionTokens };
    const hdr = { "cusp-request-id": requestId, "cusp-provider": p.provider };
    if (b.stream === true) {
      res.writeHead(200, { "content-type": "text/event-stream", ...hdr });
      const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      send({ choices: [{ index: 0, delta: { role: "assistant" } }] });
      out.words.forEach((w, i) => send({ choices: [{ index: 0, delta: { content: (i ? " " : "") + w } }] }));
      send({ choices: [{ index: 0, delta: {}, finish_reason: out.finish }] });
      send({ choices: [], usage: usageOut, cusp });
      res.end("data: [DONE]\n\n");
      return;
    }
    res.writeHead(200, { "content-type": "application/json", ...hdr });
    res.end(JSON.stringify({ id: `chatcmpl-${requestId}`, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: out.finish }], usage: usageOut, cusp }));
  }

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, server, keys, feed, reports, chain, refuse, close: () => new Promise((r) => server.close(() => r())) };
}

/** A reference engine: the honest stub behind a plain OpenAI-compatible endpoint. */
export async function startReference(tokenizer: PinnedTokenizer): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(async (req, res) => {
    const b = JSON.parse(await body(req)) as { messages: unknown[]; max_tokens?: number; stream?: boolean };
    const out = stubGenerate("honest", b.messages, Number(b.max_tokens ?? 256));
    const usage = stubUsage(tokenizer, b.messages, out);
    const content = out.words.join(" ");
    if (b.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: out.finish }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion } })}\n\n`);
      res.end("data: [DONE]\n\n");
      return;
    }
    json(res, 200, { choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: out.finish }], usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => server.close(() => r())) };
}
