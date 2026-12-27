/**
 * A test Worker for the payments front door (scripts/sf-front-door-worker.sh): the real Durable Objects
 * (AccountLedger, ProviderLedger, PaymentsOps), the real FrontDoor, and a stub provider that answers every chat
 * completion with a fixed reply and a signed receipt. `wrangler dev` runs it against a local validator, and the
 * reference `pay` CLI pays it.
 *
 * Routes: POST /v1/chat/completions (the 402 front door; GET closes an x402 channel), POST /ops/run (one settlement pass now), GET /ops/status,
 * GET /v1/node/vouchers (the provider's signed voucher pull), GET /balance?channel= or ?account=.
 */
import { countersign, publicKeyOf, receiptV1Hash, requestHashV1, responseHashV1, signReceiptV1, type ReceiptV1 } from "@cusp/sdk/receipt-v1";
import { hashedRequestFor, type BuyerRequest } from "@cusp/sdk/response";

import { doBackends } from "../../../src/payments/do-backends";
import { CuspPaymentEngine } from "../../../src/payments/engine";
import { FrontDoor, x402Offers } from "../../../src/payments/front-door";
import { AccountLedger, ProviderLedger, seedFromHex } from "../../../src/payments/ledger";
import { handleNodeVouchers, nodeVouchersDeps } from "../../../src/payments/node-vouchers";
import { PaymentsOps, treasuryOwnerFor } from "../../../src/payments/ops";
import { JsonRpc, keySigner } from "../../../src/payments/solana";
import { SOLANA_DEVNET_CAIP2 } from "../../../src/payments/x402";

export { AccountLedger, PaymentsOps, ProviderLedger };

interface Env {
  LEDGER: DurableObjectNamespace<AccountLedger>;
  PROVIDER_LEDGER: DurableObjectNamespace<ProviderLedger>;
  PAYMENTS_OPS: DurableObjectNamespace<PaymentsOps>;
  SOLANA_RPC_URL: string;
  LIFECYCLE_KEY: string;
  OPERATOR_KEY: string;
  STUB_PROVIDER_KEY: string;
  PAYMENTS_VAULT: string;
  LEG2_MINT: string;
  PC_TREASURY_OWNER?: string;
  PAYMENTS_CLUSTER?: string;
  CHALLENGE_SECRET: string;
  PRICE_PER_TOKEN_MICRO?: string;
  FEE_BPS?: string;
}

const tokens = (s: string) => Math.max(1, Math.ceil(s.length / 4));
const REPLY = "Payment channels let many small payments settle as one on-chain claim.";

function seed(hex: string, name: string): Uint8Array {
  const k = seedFromHex(hex, name);
  if (!k) throw new Error(`${name} is not set`);
  return k.seed;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const engine = new CuspPaymentEngine({ backends: doBackends(env) });
    const ops = env.PAYMENTS_OPS.get(env.PAYMENTS_OPS.idFromName("ops"));
    const provider = { seed: seed(env.STUB_PROVIDER_KEY, "STUB_PROVIDER_KEY") };
    const providerKey = publicKeyOf(provider);

    if (url.pathname === "/ops/run" && req.method === "POST") return Response.json(await ops.runNow(), { headers: { "cache-control": "no-store" } });
    if (url.pathname === "/ops/status") return Response.json(await ops.status());
    if (url.pathname === "/balance") {
      const ch = url.searchParams.get("channel");
      const account = ch ? { id: ch, session: { channel: ch, voucher: null } } : { id: url.searchParams.get("account") ?? "" };
      return Response.json(await engine.view(account));
    }
    if (url.pathname === "/v1/node/vouchers") {
      return handleNodeVouchers(req, nodeVouchersDeps(env.PROVIDER_LEDGER, async (p, s) => p === providerKey && s === providerKey, { mint: env.LEG2_MINT, treasuryOwner: treasuryOwnerFor(env), cluster: env.PAYMENTS_CLUSTER ?? "localnet" }));
    }
    if (url.pathname !== "/v1/chat/completions" || (req.method !== "POST" && req.method !== "GET")) return new Response("not found", { status: 404 });

    const raw = req.method === "GET" ? '{"messages":[]}' : await req.text();
    let body: { messages?: { role: string; content: string }[]; max_tokens?: number; model?: string };
    try {
      body = JSON.parse(raw);
    } catch {
      return Response.json({ error: { message: "body is not JSON" } }, { status: 400 });
    }
    if (!Array.isArray(body.messages)) return Response.json({ error: { message: "messages are required" } }, { status: 400 });
    const price = BigInt(env.PRICE_PER_TOKEN_MICRO ?? "50");
    const promptT = body.messages.reduce((n, m) => n + tokens(String(m.content ?? "")), 0);
    const maxT = Math.max(1, Math.min(body.max_tokens ?? 64, 1024));
    const ceiling = BigInt(promptT + maxT) * price;

    const lifecycle = keySigner(seed(env.LIFECYCLE_KEY, "LIFECYCLE_KEY"));
    const door = new FrontDoor({
      engine,
      rpc: new JsonRpc(env.SOLANA_RPC_URL),
      lifecycle,
      operator: publicKeyOf({ seed: seed(env.OPERATOR_KEY, "OPERATOR_KEY") }),
      vault: env.PAYMENTS_VAULT,
      mint: env.LEG2_MINT,
      mppNetwork: (env.PAYMENTS_CLUSTER as "devnet" | "localnet") ?? "localnet",
      x402Network: SOLANA_DEVNET_CAIP2,
      pricePerTokenMicro: price,
      suggestedDepositMicro: 1_000_000n,
      minimumDepositMicro: 100_000n,
      maxDepositMicro: 5_000_000n,
      challengeSecret: new TextEncoder().encode(env.CHALLENGE_SECRET),
      realm: url.host,
      treasuryOwner: treasuryOwnerFor(env),
      ops,
      // Every x402 offer, as the gateway makes them; ?x402=exact (or any other) narrows them, since a client picks its own favourite.
      x402Schemes: x402Offers({ X402_OFFERS: url.searchParams.get("x402") ?? "" }),
    });
    if (req.method === "GET") return door.handleGet(req);
    return door.handle(new Request(req.url, { method: "POST", headers: req.headers, body: raw }), ceiling, async ({ requestId, ceilingMicro }) => {
      const completionT = Math.min(maxT, tokens(REPLY));
      const actual = BigInt(promptT + completionT) * price;
      const draft = { ...receiptFor(requestId, providerKey, promptT, completionT), model: body.model ?? "local/stub", responseHash: responseHashV1({ content: REPLY, finish_reason: "stop" }) };
      const receipt = signReceiptV1(provider, { ...draft, requestHash: requestHashV1(hashedRequestFor(body as BuyerRequest, draft)) });
      const billedMicro = (actual < ceilingMicro ? actual : ceilingMicro).toString();
      const countersignature = countersign(provider, { requestId, receiptHash: receiptV1Hash(receipt.receipt), billedMicro, payer: "door", channel: null, cumulativeMicro: null });
      // The provider earns the price minus CUSP's fee; the ledger wakes the settlement loop to open its channel.
      const fee = (actual * BigInt(env.FEE_BPS ?? "200")) / 10_000n;
      await engine.creditProvider(providerKey, actual - fee, requestId);
      return {
        status: 200,
        actualMicro: actual < ceilingMicro ? actual : ceilingMicro,
        receipt,
        json: {
          id: `chatcmpl-${requestId}`,
          object: "chat.completion",
          model: body.model ?? "local/stub",
          choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }],
          usage: { prompt_tokens: promptT, completion_tokens: completionT, total_tokens: promptT + completionT },
          cusp: { requestId, provider: providerKey, model: draft.model, manifestRoot: draft.manifestRoot, tier: "signed", costMicro: billedMicro, receipt, countersignature },
        },
      };
    });
  },
};

function receiptFor(requestId: string, provider: string, promptTokens: number, completionTokens: number): ReceiptV1 {
  return {
    v: 1,
    requestId,
    provider,
    signer: provider,
    model: "local/stub",
    manifestRoot: "0".repeat(64),
    quantization: "q4_k_m",
    kvCacheDtype: null,
    engine: "stub",
    engineVersion: null,
    gpuClass: null,
    servedVia: "self",
    upstream: null,
    sampling: { temperature: 0, top_p: 1, top_k: null, max_tokens: 64, seed: 0 },
    requestHash: "0".repeat(64),
    responseHash: "0".repeat(64),
    promptTokens,
    completionTokens,
    cachedTokens: 0,
    reasoningTokens: 0,
    finishReason: "stop",
    ttftMs: 1,
    latencyMs: 2,
    servedAt: Math.floor(Date.now() / 1000),
    offerVersion: 1,
    nonce: requestId,
  };
}
