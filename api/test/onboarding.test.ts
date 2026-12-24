/** Next steps for a new provider: who may ask what, the devnet faucet's limits, and nodes that follow the chain. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";

import { Hono } from "hono";

import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { CATALOG } from "../src/catalog/models";
import type { ChainProvider } from "../src/chain/registry";
import type { Env } from "../src/env";
import { ApiError } from "../src/errors";
import { checkFaucet, expectedRow, faucetLow, faucetStatus, fundInstructions, fundTerms, refreshChangedNodes, registerOnboardingRoutes, shortfall } from "../src/onboarding";

const addr = (b: number) => publicKeyOf({ seed: new Uint8Array(32).fill(b) });
const MODEL = CATALOG.find((m) => m.id === "qwen/qwen3-8b")!;
const ROOT = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const [WALLET, NODE, OTHER] = [addr(1), addr(2), addr(3)];

/** D1 over an in-memory SQLite database with every migration applied, so the queries run against the real schema. */
function d1(): D1Database {
  const db = new DatabaseSync(":memory:");
  const dir = join(import.meta.dirname, "../migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  const prepare = (sql: string) => {
    let args: never[] = [];
    const s = {
      bind: (...a: unknown[]) => ((args = a as never[]), s),
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    };
    return s;
  };
  return { prepare } as unknown as D1Database;
}

let db: D1Database;
let env: Env & Record<string, unknown>;
let asked: { signer: string; path: string }[];
let balance: Record<string, number>;
let tokens: Record<string, string>;
let sendError: { code: number; message: string } | "http" | null;
let sent: number;

const FAUCET = addr(9);
const app = new Hono<{ Bindings: Env }>();
app.onError((e, c) => (e instanceof ApiError ? c.json({ code: e.code }, e.status as 400) : c.json({ code: "chain", message: String(e) }, 503)));
registerOnboardingRoutes(app, {
  session: async (c) => {
    const s = c.req.header("authorization");
    if (!s) throw new ApiError(401, "authentication_error", "missing_session", "sign in");
    return s;
  },
  ipHash: async (c) => c.req.header("x-ip") ?? "ip",
  houseProviders: () => new Set([addr(20)]),
});
const call = async (method: string, path: string, o: { as?: string; ip?: string; body?: unknown } = {}) => {
  const r = await app.request(`http://x/v1/providers/${path}`, { method, headers: { ...(o.as ? { authorization: o.as } : {}), ...(o.ip ? { "x-ip": o.ip } : {}) }, ...(o.body ? { body: JSON.stringify(o.body) } : {}) }, env);
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};
const endpoint = (o: { provider?: string; signer?: string; status?: string; offer?: number | null; connected?: number; root?: string }) =>
  db
    .prepare("INSERT INTO endpoints (signer, model, provider, name, operator, manifest_root, quantization, context_length, max_output, supports, status, offer_version, connected, last_seen) VALUES (?, ?, ?, 'n', 'independent', ?, 'int4', 32768, 8192, '{\"tools\":true}', ?, ?, ?, ?)")
    .bind(o.signer ?? NODE, MODEL.id, o.provider ?? WALLET, o.root ?? ROOT, o.status ?? "unregistered", o.offer ?? null, o.connected ?? 1, Date.now())
    .run();
const onChain = (o: { provider?: string; signers?: string[]; version?: number }) =>
  db
    .prepare("INSERT INTO chain_providers (provider, name, status, stake_micro, stake_mint, signers, offers, synced_at) VALUES (?, 'n', 'registered', '10000000', 'M', ?, ?, 1)")
    .bind(o.provider ?? WALLET, JSON.stringify(o.signers ?? [NODE]), JSON.stringify(o.version ? { [MODEL.id]: { priceIn: "1", priceOut: "1", priceCached: "1", version: o.version, manifestRoot: ROOT } } : {}))
    .run();

beforeEach(() => {
  db = d1();
  asked = [];
  balance = { [FAUCET]: 1_000_000_000 };
  tokens = {};
  sendError = null;
  sent = 0;
  env = {
    DB: db,
    CLUSTER: "devnet",
    SOLANA_RPC_URL: "http://rpc.invalid",
    PROVIDER_FAUCET_KEY: Buffer.alloc(32, 9).toString("hex"),
    PROVIDERS: {
      idFromName: (n: string) => n,
      get: (signer: string) => ({
        fetch: async (url: string) => {
          asked.push({ signer, path: new URL(url).pathname });
          return url.endsWith("/info") ? Response.json({ node: { version: "0.1.4", features: ["cosign"] } }) : url.endsWith("/cosign") ? Response.json({ signature: "ab".repeat(64) }) : Response.json({ status: "probation" });
        },
      }),
    },
  } as unknown as typeof env;
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    const q = JSON.parse(init.body) as { method: string; params: [string] };
    const ok = (result: unknown) => Response.json({ result });
    if (q.method === "getBalance") return ok({ value: balance[q.params[0]] ?? 0 });
    // The first token account asked for in a claim is the wallet's, the second the faucet's.
    if (q.method === "getTokenAccountBalance") return tokens[q.params[0]] ? ok({ value: { amount: tokens[q.params[0]] } }) : Response.json({ error: { code: -32602, message: "could not find account" } });
    if (q.method === "getLatestBlockhash") return ok({ value: { blockhash: addr(40), lastValidBlockHeight: 1 } });
    if (q.method === "sendTransaction") {
      sent++;
      return sendError === "http" ? new Response("", { status: 400 }) : sendError ? Response.json({ error: sendError }) : ok("sig");
    }
    throw new Error(q.method);
  }) as unknown as typeof fetch;
});

test("the record: this address's nodes and registration, readable by anyone", async () => {
  await endpoint({});
  await endpoint({ signer: OTHER, connected: 0 });
  await endpoint({ provider: addr(5), signer: addr(6) });
  const before = (await call("GET", `${WALLET}/onboarding`)).body;
  assert.equal(before.chain, null);
  assert.deepEqual(before.nodes.map((n: any) => [n.signer, n.connected, n.version, n.cosign, n.registered]), [[NODE, true, "0.1.4", true, false], [OTHER, false, null, false, false]]);
  assert.deepEqual([before.nodes[0].models[0].id, before.nodes[0].models[0].accepted], [MODEL.id, true]);
  assert.deepEqual([before.fund.usdc_micro, before.fund.lamports], ["25000000", "50000000"]);
  await onChain({ version: 3 });
  const after = (await call("GET", `${WALLET}/onboarding`)).body;
  assert.equal(after.nodes[0].registered, true);
  assert.deepEqual([after.chain.status, after.chain.stake_micro, after.chain.offers[MODEL.id].version], ["registered", "10000000", 3]);
  assert.equal((await call("GET", "nonsense/onboarding")).status, 400);
});

test("only the provider's own session reaches its node's key or the faucet", async () => {
  await endpoint({});
  const body = { message: "AAAA" };
  for (const path of [`${WALLET}/nodes/${NODE}/cosign`, `${WALLET}/fund`]) {
    assert.equal((await call("POST", path, { body })).status, 401, path);
    assert.equal((await call("POST", path, { as: OTHER, body })).status, 403, path);
  }
  assert.equal((await call("POST", `${WALLET}/nodes/${OTHER}/cosign`, { as: WALLET, body })).status, 404, "a key that is not this provider's node");
  assert.equal((await call("POST", `${WALLET}/nodes/${NODE}/cosign`, { as: WALLET, body: { message: "not base64!" } })).status, 400);
  assert.deepEqual(asked, [], "no node was asked");
  assert.equal(sent, 0);
  const r = await call("POST", `${WALLET}/nodes/${NODE}/cosign`, { as: WALLET, body });
  assert.deepEqual([r.status, r.body.signature], [200, "ab".repeat(64)]);
  assert.deepEqual(asked, [{ signer: NODE, path: "/cosign" }]);
});

test("nodes follow the chain: only those whose row no longer matches are refreshed, never the house's", async () => {
  await endpoint({});
  await endpoint({ provider: addr(5), signer: addr(6), status: "probation", offer: 2 });
  await endpoint({ provider: addr(20), signer: addr(21) });
  await endpoint({ provider: addr(7), signer: addr(8) });
  await onChain({ version: 1 });
  await onChain({ provider: addr(5), signers: [addr(6)], version: 2 });
  await onChain({ provider: addr(20), signers: [addr(21)], version: 1 });
  assert.equal(await refreshChangedNodes(env, new Set([addr(20)])), 1);
  assert.deepEqual(asked, [{ signer: NODE, path: "/refresh" }]);
  const chain: ChainProvider = { provider: WALLET, name: "n", status: "active", stakeMicro: "1", stakeMint: null, signers: [NODE], offers: { [MODEL.id]: { priceIn: "1", priceOut: "1", priceCached: "1", version: 4, manifestRoot: ROOT } as never } };
  assert.deepEqual(expectedRow(chain, { signer: NODE, model: MODEL.id, manifest_root: ROOT }), { status: "active", offerVersion: 4 });
  assert.deepEqual(expectedRow(chain, { signer: NODE, model: MODEL.id, manifest_root: "00".repeat(32) }), { status: "active", offerVersion: null });
  assert.deepEqual(expectedRow(chain, { signer: OTHER, model: MODEL.id, manifest_root: ROOT }), { status: "unregistered", offerVersion: null });
});

test("faucet amounts: what the wallet lacks, one transfer per coin", () => {
  const t = fundTerms(env)!;
  assert.deepEqual(shortfall(t, { micro: 0n, lamports: 0n }), { usdcMicro: 25_000_000n, lamports: 50_000_000n });
  assert.deepEqual(shortfall(t, { micro: 24_000_000n, lamports: 25_000_000n }), { usdcMicro: 1_000_000n, lamports: 0n });
  assert.equal(fundInstructions(FAUCET, WALLET, addr(30), { usdcMicro: 1n, lamports: 0n }).length, 2);
  assert.equal(fundInstructions(FAUCET, WALLET, addr(30), t).length, 3);
  assert.equal(faucetLow(t, { micro: 100_000_000n, lamports: 205_000_000n }), false);
  assert.equal(faucetLow(t, { micro: 99_999_999n, lamports: 205_000_000n }), true);
  assert.equal(faucetLow(t, { micro: 100_000_000n, lamports: 204_999_999n }), true);
  assert.equal(fundTerms({ ...env, PROVIDER_FAUCET_KEY: undefined } as never), null);
  assert.equal(fundTerms({ ...env, CLUSTER: "mainnet-beta" } as never), null);
});

/** Every token account holds enough unless a test says otherwise, so claims are limited by the rules under test. */
async function stock(wallets: string[]): Promise<void> {
  const { associatedTokenAddress } = await import("../src/payments/solana");
  const { primaryMint } = await import("../src/payments/mints");
  tokens[associatedTokenAddress(primaryMint(env), FAUCET)] = "1000000000";
  for (const w of wallets) tokens[associatedTokenAddress(primaryMint(env), w)] = "25000000";
}

test("faucet limits: once a day per wallet and per network, a daily total, and none for a wallet that has enough", async () => {
  await stock([OTHER]);
  assert.equal((await call("POST", `${WALLET}/fund`, { as: WALLET, ip: "a" })).status, 200);
  assert.equal((await call("POST", `${WALLET}/fund`, { as: WALLET, ip: "b" })).body.code, "fund_limit", "same wallet");
  assert.equal((await call("POST", `${addr(50)}/fund`, { as: addr(50), ip: "a" })).body.code, "fund_limit", "same network");
  balance[OTHER] = 50_000_000;
  assert.equal((await call("POST", `${OTHER}/fund`, { as: OTHER, ip: "c" })).body.code, "fund_not_needed");
  const more = await Promise.all(Array.from({ length: 14 }, (_, i) => call("POST", `${addr(60 + i)}/fund`, { as: addr(60 + i), ip: `n${i}` })));
  assert.equal(more.filter((r) => r.status === 200).length, 9, "10 a day in all, the first one included");
  assert.equal(sent, 10);
  const twice = await Promise.all([1, 2, 3].map(() => call("POST", `${WALLET}/fund`, { as: WALLET, ip: "z" })));
  assert.ok(twice.every((r) => r.body.code === "fund_limit"));
});

test("a claim is freed only when the transfer certainly did not go out", async () => {
  await stock([]);
  sendError = { code: -32002, message: "Transaction simulation failed" };
  assert.equal((await call("POST", `${WALLET}/fund`, { as: WALLET })).status, 503);
  sendError = "http";
  assert.equal((await call("POST", `${WALLET}/fund`, { as: WALLET })).status, 503, "the refused one was freed");
  sendError = null;
  assert.equal((await call("POST", `${WALLET}/fund`, { as: WALLET })).body.code, "fund_limit", "an unknown outcome still counts");
});

test("an empty faucet refuses without using up the claim, and /v1/status says it is low", async () => {
  assert.equal((await call("POST", `${WALLET}/fund`, { as: WALLET })).body.code, "fund_empty");
  assert.equal(await faucetStatus(env), "not checked yet");
  await checkFaucet(env);
  assert.match(await faucetStatus(env), /^low: 1\.000 SOL, 0\.00 CUSP USDC$/);
  await stock([]);
  await checkFaucet(env);
  assert.equal(await faucetStatus(env), "ok");
  assert.equal((await call("POST", `${WALLET}/fund`, { as: WALLET })).status, 200);
  assert.equal(await faucetStatus({ ...env, PROVIDER_FAUCET_KEY: undefined } as never), "off");
});
