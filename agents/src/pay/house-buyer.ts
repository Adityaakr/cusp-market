/**
 * House buyer: an OpenAI-compatible upstream for `pay gate api` (distribution/pay/cusp-gate.yml), so pay.sh clients
 * (`pay curl`, `pay claude`, pay's MCP) can use CUSP per call with no CUSP account:
 *
 *   pay client --402 (x402 upto, USDC)--> pay gate --> house buyer --API key--> CUSP gateway --> provider node
 *
 * The house pays CUSP from its own account and checks every answer's receipt and countersignature before relaying
 * it. The relayed body keeps OpenAI's `usage` block (which pay meters) and the `cusp` object, so the paying client can
 * check the receipt itself; `x-cusp-receipt-check` says whether the house's check passed. Answers that fail the check
 * are not relayed (502), so pay refunds them.
 *
 *   CUSP_API_KEY=cusp_sk_… tsx src/pay/house-buyer.ts [--port 18300]
 *
 * Binds 127.0.0.1 only: put pay gate in front of it, never expose it directly (it spends the house's credits for
 * anyone who can reach it). Requests from web pages are refused: any page open on this machine could otherwise post
 * here and spend them. Streaming is not relayed yet; pay meters the final usage of a JSON body.
 */
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import { CuspApi, CuspApiError, CUSP_API_URL, type ChatRequest } from "@cusp/sdk/api";

/** Largest request body relayed. */
const MAX_BODY = 1024 * 1024;

export interface HouseBuyerOptions {
  api: CuspApi;
  /** Models the house resells; default every catalogue model. */
  models?: string[];
  /** Ceiling on `max_tokens` (default 1024). */
  maxTokens?: number;
  /** 0 picks a free port; the returned url has the real one. */
  port: number;
  log?: (s: string) => void;
}

export async function startHouseBuyer(opts: HouseBuyerOptions): Promise<{ url: string; close(): Promise<void> }> {
  const log = opts.log ?? ((s: string) => console.log(`[house-buyer] ${s}`));
  const cap = opts.maxTokens ?? 1024;
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    try {
      // Browsers put an Origin on every cross-site POST; pay gate and other servers send none.
      if (req.headers.origin !== undefined) return send(403, { error: { message: "requests from web pages are refused", type: "permission_error" } });
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && (url.pathname === "/v1/models" || url.pathname === "/models")) {
        const models = (await opts.api.models()).filter((m) => !opts.models || opts.models.includes(m.id));
        return send(200, { object: "list", data: models.map((m) => ({ id: m.id, object: "model", owned_by: m.owned_by })) });
      }
      if (req.method !== "POST" || !(url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions")) {
        return send(404, { error: { message: `no route ${req.method} ${url.pathname}`, type: "not_found_error" } });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > MAX_BODY) return send(413, { error: { message: `the request is larger than ${MAX_BODY} bytes`, type: "invalid_request_error" } }, { connection: "close" });
        chunks.push(c as Buffer);
      }
      let body: ChatRequest;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ChatRequest;
      } catch {
        return send(400, { error: { message: "body is not JSON", type: "invalid_request_error" } });
      }
      if (body.stream) return send(400, { error: { message: "streaming is not relayed by the house buyer; send stream: false", type: "invalid_request_error" } });
      if (opts.models && !opts.models.includes(body.model)) return send(404, { error: { message: `this endpoint serves ${opts.models.join(", ")}`, type: "not_found_error" } });
      const asked = body.max_tokens ?? body.max_completion_tokens ?? cap;
      if (!Number.isInteger(asked) || asked < 1) return send(400, { error: { message: "max_tokens must be a positive whole number", type: "invalid_request_error" } });
      const max = Math.min(asked, cap);
      const r = await opts.api.chat({
        ...body,
        max_tokens: max,
        max_completion_tokens: undefined,
        // Only the models this endpoint sells may answer.
        ...(opts.models ? { models: undefined, fallbacks: false } : {}),
      });
      if (!r.check.ok) {
        log(`refused ${r.cusp?.requestId}: ${r.check.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`);
        return send(502, { error: { message: "the provider's receipt did not check out; nothing is charged", type: "provider_error", code: "receipt_check_failed" } });
      }
      log(`${body.model} ${r.cusp?.requestId} via ${r.cusp?.provider} cost ${r.cusp?.costMicro}`);
      return send(200, r.completion, {
        "x-cusp-receipt-check": "ok",
        "x-cusp-request-id": r.cusp?.requestId ?? "",
        "x-cusp-provider": r.cusp?.provider ?? "",
        "x-cusp-tier": r.cusp?.tier ?? "",
      });
    } catch (e) {
      if (e instanceof CuspApiError) return send(e.status, e.body);
      log(`error: ${(e as Error).message}`);
      return send(500, { error: { message: "house buyer error", type: "server_error" } });
    }
  });
  await new Promise<void>((r) => server.listen(opts.port, "127.0.0.1", r));
  const addr = server.address();
  const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : opts.port}`;
  return { url, close: () => new Promise((r) => server.close(() => r())) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const at = process.argv.indexOf("--port");
  const port = at > 0 ? Number(process.argv[at + 1]) : 18300;
  if (!process.env.CUSP_API_KEY) throw new Error("set CUSP_API_KEY (the house account's key)");
  const api = new CuspApi({ baseUrl: process.env.CUSP_API_URL ?? CUSP_API_URL, apiKey: process.env.CUSP_API_KEY });
  const h = await startHouseBuyer({ api, port, models: process.env.CUSP_MODELS?.split(",") });
  console.log(`[house-buyer] listening on ${h.url}, paying ${api.baseUrl}`);
}
