/**
 * The gateway's /mcp endpoint (src/mcp.ts): the SDK's MCP core over streamable HTTP, each tool call run against the
 * gateway's own routes with the caller's key and IP carried over.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { serveMcp } from "../src/mcp";

const KEY = "cusp_sk_TESTTESTTESTTESTTESTTESTTEST";

function inner() {
  const seen: { path: string; auth: string | null; ip: string | null }[] = [];
  const handle = (r: Request) => {
    const u = new URL(r.url);
    seen.push({ path: u.pathname, auth: r.headers.get("authorization"), ip: r.headers.get("cf-connecting-ip") });
    if (u.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "a/b", name: "B", context_length: 8, cusp: { licence: "x", endpoints: 1, pricing: { prompt: "1", completion: "2" }, tiers: ["signed"], supports: {} } }] });
    if (u.pathname === "/v1/account") return r.headers.get("authorization") === `Bearer ${KEY}` ? Response.json({ account: "w", mode: "credits" }) : Response.json({ error: { message: "missing key", type: "authentication_error", code: "invalid_api_key" } }, { status: 401 });
    return Response.json({ error: { message: "no route", type: "not_found_error", code: "route_not_found" } }, { status: 404 });
  };
  return { seen, handle };
}

const rpc = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://api.test/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "cf-connecting-ip": "203.0.113.9", ...headers }, body: JSON.stringify(body) });

test("/mcp: initialize, then only free tools without a key", async () => {
  const g = inner();
  const init = await serveMcp(rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }), g.handle);
  assert.equal(init.status, 200);
  assert.equal(init.headers.get("mcp-protocol-version"), "2025-06-18");
  const j = (await init.json()) as { result: { serverInfo: { name: string }; capabilities: { tools: unknown } } };
  assert.equal(j.result.serverInfo.name, "cusp");
  assert.ok(j.result.capabilities.tools);
  assert.equal((await serveMcp(rpc({ jsonrpc: "2.0", method: "notifications/initialized" }), g.handle)).status, 202);
  const list = (await (await serveMcp(rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }), g.handle)).json()) as { result: { tools: { name: string }[] } };
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes("cusp_models") && names.includes("cusp_quote"));
  assert.ok(!names.includes("cusp_chat") && !names.includes("cusp_chat_x402"));
});

test("/mcp: a tool call runs against the gateway's own routes with the caller's key and IP", async () => {
  const g = inner();
  const call = (name: string, auth?: string) => serveMcp(rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: {} } }, auth ? { authorization: auth } : {}), g.handle);
  const models = (await (await call("cusp_models")).json()) as { result: { content: { text: string }[] } };
  assert.equal(JSON.parse(models.result.content[0]!.text)[0].id, "a/b");
  assert.deepEqual(g.seen[0], { path: "/v1/models", auth: null, ip: "203.0.113.9" });
  const acct = (await (await call("cusp_account", `Bearer ${KEY}`)).json()) as { result: { content: { text: string }[]; isError?: boolean } };
  assert.equal(acct.result.isError, undefined);
  assert.equal(JSON.parse(acct.result.content[0]!.text).mode, "credits");
  assert.equal(g.seen.at(-1)!.auth, `Bearer ${KEY}`);
  const noKey = (await (await call("cusp_account")).json()) as { result: { isError: boolean; content: { text: string }[] } };
  assert.equal(noKey.result.isError, true);
  assert.match(noKey.result.content[0]!.text, /needs a CUSP API key/);
});

test("/mcp: stateless: GET is refused, bad JSON is a parse error, batches answer each request", async () => {
  const g = inner();
  assert.equal((await serveMcp(new Request("https://api.test/mcp"), g.handle)).status, 405);
  const bad = await serveMcp(new Request("https://api.test/mcp", { method: "POST", body: "{" }), g.handle);
  assert.equal(bad.status, 400);
  const batch = (await (await serveMcp(rpc([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "nope" }]), g.handle)).json()) as { id: number; error?: { code: number } }[];
  assert.deepEqual(batch.map((x) => [x.id, x.error?.code ?? 0]), [[1, 0], [2, -32601]]);
});
