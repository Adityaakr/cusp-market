/**
 * House buyer: an OpenAI-compatible upstream for `pay gate api`, so pay.sh clients (`pay curl`, `pay claude`, pay's
 * MCP) can buy CUSP inference per call with no CUSP account, from claims an operator already holds.
 *
 *   pay client --402 (x402 upto / MPP session, USDC)--> pay gate --> house buyer --CUSP channel + vouchers--> gateway
 *
 * The house holds claims bought wholesale on CUSP (quote -> buy -> open, at start) and spends them per request through
 * a verified CuspGatewaySession: each response's provider receipt is checked against the chain before the house signs
 * a voucher. The response keeps the gateway's OpenAI `usage` block, which pay's `openai-compatible` usage preset meters,
 * and the CUSP receipt headers, so the paying client can check the receipt itself.
 *
 * It predates the gateway's native 402 front door (gateway/src/spot/front-door.ts, CUSP_SPOT_FRONT_DOOR=1), which lets
 * pay clients pay the gateway directly. The house buyer remains a way for an operator to resell forward claims it holds
 * at its own per-token price.
 *
 *   tsx src/pay/house-buyer.ts --rpc http://127.0.0.1:18899 --gateway http://127.0.0.1:18080 \
 *     --wallet house.json --model cusp-stub/llama-3.1-8b-instruct --tokens 100000 [--port 18300]
 *
 * Binds 127.0.0.1 only: put pay gate in front of it, never expose it directly (it spends the house's claims for
 * anyone who can reach it).
 */
import { Connection, createCuspClient, HEADERS, keypairWallet, PublicKey } from "@cusp/sdk";
import { loadKeypair } from "@cusp/sdk/node";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import { CuspBuyer } from "../buyer";

export interface HouseBuyerOptions {
  buyer: CuspBuyer;
  /** Models the house serves, each with the channel it pays from. */
  channels: Map<string, string>;
  /** 0 picks a free port; the returned url has the real one. */
  port: number;
  log?: (s: string) => void;
}

export async function startHouseBuyer(opts: HouseBuyerOptions): Promise<{ url: string; close(): Promise<void> }> {
  const log = opts.log ?? ((s: string) => console.log(`[house-buyer] ${s}`));
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && (url.pathname === "/v1/models" || url.pathname === "/models")) {
        return send(200, { object: "list", data: [...opts.channels.keys()].map((id) => ({ id, object: "model", owned_by: "cusp" })) });
      }
      if (req.method !== "POST" || !(url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions")) {
        return send(404, { error: { message: `no route ${req.method} ${url.pathname}`, type: "not_found" } });
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      let body: { model?: string; messages?: { role: "system" | "user" | "assistant"; content: string }[]; max_tokens?: number; temperature?: number; stream?: boolean };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send(400, { error: { message: "body is not JSON", type: "invalid_request_error" } });
      }
      const model = body.model ?? [...opts.channels.keys()][0];
      const channel = opts.channels.get(model);
      if (!channel) return send(404, { error: { message: `this house buyer serves ${[...opts.channels.keys()].join(", ")}`, type: "model_not_found" } });
      if (!Array.isArray(body.messages) || body.messages.length === 0) return send(400, { error: { message: "messages are required", type: "invalid_request_error" } });
      if (body.stream) return send(400, { error: { message: "streaming is not supported yet; send stream: false", type: "invalid_request_error" } });
      const r = await opts.buyer.call({ model, messages: body.messages, maxTokens: body.max_tokens, temperature: body.temperature, channel });
      log(`${model}: ${r.totalTokens} tokens from ${r.channel.slice(0, 8)}…, receipt ${r.receiptVerified ? "verified" : "FAILED"}, owed ${r.owed}`);
      const receipt = Buffer.from(JSON.stringify(r.completion.cusp?.receipt ?? null)).toString("base64");
      return send(200, r.completion, { [HEADERS.receipt]: receipt, [HEADERS.paidChannel]: r.channel, "x-cusp-receipt-verified": String(r.receiptVerified) });
    } catch (e) {
      log(`request failed: ${(e as Error).message}`);
      // A 5xx tells pay gate the upstream failed, so it settles nothing for this call (missing_usage: refund).
      return send(502, { error: { message: (e as Error).message, type: "cusp_upstream_error" } });
    }
  });
  await new Promise<void>((r) => server.listen(opts.port, "127.0.0.1", r));
  const addr = server.address();
  const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : opts.port}`;
  log(`OpenAI-compatible upstream on ${url}/v1 for ${[...opts.channels.keys()].join(", ")}`);
  return { url, close: () => new Promise((r) => server.close(() => r())) };
}

/** Buy `tokens` claims of `model` and open a channel for the house; reuses an open channel this process holds. */
export async function stockHouse(buyer: CuspBuyer, model: string, tokens: bigint): Promise<string> {
  const q = await buyer.quote({ modelId: model, tokens });
  if (!q.ok) throw new Error(`cannot stock ${model}: ${q.reason}`);
  await buyer.buy(q.quote);
  const opened = await buyer.open(q.quote.block, q.quote.qty);
  return opened.channel;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (k: string, d?: string) => {
    const i = process.argv.indexOf(`--${k}`);
    const v = i >= 0 ? process.argv[i + 1] : d;
    if (v === undefined) throw new Error(`missing --${k}`);
    return v;
  };
  const connection = new Connection(arg("rpc"), "confirmed");
  const programId = process.argv.includes("--program-id") ? new PublicKey(arg("program-id")) : undefined;
  const client = createCuspClient({ connection, programId, wallet: keypairWallet(loadKeypair(arg("wallet"))) });
  const buyer = new CuspBuyer({ client, gatewayUrl: arg("gateway") });
  const model = arg("model");
  const channel = await stockHouse(buyer, model, BigInt(arg("tokens", "100000")));
  await startHouseBuyer({ buyer, channels: new Map([[model, channel]]), port: Number(arg("port", "18300")) });
}
