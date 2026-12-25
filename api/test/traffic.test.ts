/** Whose traffic a request is, the public speed figures over people's own requests, and the keep-warm requests. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { goesCold, keepWarm, keepWarmInput, KEEP_WARM_IDLE_MS, KEEP_WARM_TOKENS } from "../src/capacity/keep-warm";
import { CATALOG } from "../src/catalog/models";
import type { EndpointRow } from "../src/directory/endpoints";
import type { Env } from "../src/env";
import { DAY_SAMPLE, MIN_SAMPLE, speedOf, ttftMedian } from "../src/network";
import { verifierAccounts, WARM_ACCOUNT } from "../src/referrals/rules";
import { setInternal, TRAFFIC_SQL, trafficHeader } from "../src/traffic";

const DAY = 86_400_000;
const NOW = 100 * DAY;
const MODEL = CATALOG[0]!.id;
type Arg = string | number | null;

/** D1 over an in-memory SQLite database with every migration applied. */
function database(): { db: DatabaseSync; d1: D1Database } {
  const db = new DatabaseSync(":memory:");
  const dir = join(import.meta.dirname, "../migrations");
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  const prepare = (sql: string) => {
    let args: Arg[] = [];
    const run = () => ({ results: db.prepare(sql).all(...args) });
    const stmt = { bind: (...a: Arg[]) => ((args = a), stmt), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => run(), run: async () => run(), sync: run };
    return stmt;
  };
  return { db, d1: { prepare, batch: async (xs: { sync(): unknown }[]) => xs.map((x) => x.sync()) } as unknown as D1Database };
}

let id = 0;
function add(db: DatabaseSync, r: { account?: string; provider?: string; signer?: string; model?: string; ttft: number | null; ago: number; traffic?: string | null; status?: string }) {
  db.prepare("INSERT INTO requests (id, account, provider, signer, model, status, ttft_ms, created_at, traffic) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(`r${id++}`, r.account ?? "someone", r.provider ?? "P", r.signer ?? "S", r.model ?? MODEL, r.status ?? "ok", r.ttft, NOW - r.ago, r.traffic ?? null);
}
function endpoint(db: DatabaseSync, e: { provider: string; model?: string; signer?: string; name?: string; connected?: number; routable?: number; engine?: string }) {
  db.prepare("INSERT INTO endpoints (signer, model, provider, name, operator, manifest_root, quantization, context_length, max_output, price_in, price_out, price_cached, offer_version, status, routable, connected, last_seen, engine) VALUES (?, ?, ?, ?, 'cusp', 'r', 'bf16', 32768, 4096, '50000', '200000', '25000', 1, 'active', ?, ?, ?, ?)").run(
    e.signer ?? e.provider, e.model ?? MODEL, e.provider, e.name ?? e.provider, e.routable ?? 1, e.connected ?? 1, NOW, e.engine ?? "ollama");
}

test("the speed figures leave out CUSP's own requests and keep-warm ones; the internal view adds only its own", async () => {
  const { db, d1 } = database();
  for (const ttft of [100, 200, 300, 400, 500]) add(db, { ttft, ago: 1000 });
  for (let i = 0; i < 6; i++) add(db, { ttft: 9000, ago: 1000, traffic: "internal" });
  for (let i = 0; i < 50; i++) add(db, { ttft: 1, ago: 1000, traffic: "warm" });
  assert.deepEqual(await ttftMedian(d1, null), { p50_ms: 300, n: 5 });
  assert.deepEqual(await ttftMedian(d1, null, { all: true }), { p50_ms: 9000, n: 11 });
  assert.equal((await speedOf(d1, { now: NOW })).network.p50_ms, 300);
  assert.equal((await speedOf(d1, { now: NOW, all: true })).network.n, 11);
});

test("flagging an account takes its past and new requests out of the figures, and unflagging puts them back", async () => {
  const { db, d1 } = database();
  for (let i = 0; i < 5; i++) add(db, { account: "checker", ttft: 50, ago: 1000 });
  for (let i = 0; i < 5; i++) add(db, { account: "person", ttft: 400, ago: 1000 });
  add(db, { account: "checker", ttft: 1, ago: 1000, traffic: "warm" });
  await setInternal(d1, ["checker"], true, "live checks", NOW);
  assert.deepEqual(await ttftMedian(d1, null), { p50_ms: 400, n: 5 });
  const logged = (traffic: string | null, account: string) => (db.prepare(`SELECT ${TRAFFIC_SQL} AS t`).get(traffic, account) as { t: string | null }).t;
  assert.equal(logged(null, "checker"), "internal", "a new request of a flagged account");
  assert.equal(logged(null, "person"), null);
  assert.equal(logged("internal", "person"), "internal", "a request that says so itself");
  await setInternal(d1, ["checker"], false, null, NOW);
  assert.equal((await ttftMedian(d1, null)).n, 10, "the keep-warm request stays out");
});

test("end to end is the same requests by the gateway's clock, beside the provider's figure and never instead of it", async () => {
  const { db, d1 } = database();
  for (const ttft of [100, 200, 300, 400, 500]) add(db, { ttft, ago: 1000 });
  db.exec("UPDATE requests SET gw_ttft_ms = ttft_ms + 250");
  add(db, { ttft: 50, ago: 1000, traffic: "internal" });
  db.exec("UPDATE requests SET gw_ttft_ms = 60 WHERE traffic = 'internal'");
  const s = await speedOf(d1, { now: NOW });
  assert.deepEqual(s.network, { p50_ms: 300, n: 5, window: "7d" });
  assert.deepEqual(s.end_to_end, { p50_ms: 550, n: 5, window: "7d" });
});

test("only `internal` is taken from the header: a buyer cannot mark a request keep-warm", () => {
  assert.equal(trafficHeader(new Headers({ "x-cusp-traffic": "Internal" })), "internal");
  assert.equal(trafficHeader(new Headers({ "x-cusp-traffic": "warm" })), undefined);
  assert.equal(trafficHeader(new Headers()), undefined);
});

test("the window is the last day once it has enough requests, else 7 days, else all time, and the figure says which", async () => {
  const { db, d1 } = database();
  assert.deepEqual(await speedOf(d1, { now: NOW }), { network: { p50_ms: null, n: 0, window: "all" }, fastest_route: null, end_to_end: { p50_ms: null, n: 0, window: "all" } });
  for (let i = 0; i < MIN_SAMPLE; i++) add(db, { ttft: 900, ago: 30 * DAY });
  assert.deepEqual((await speedOf(d1, { now: NOW })).network, { p50_ms: 900, n: MIN_SAMPLE, window: "all" });
  for (let i = 0; i < 20; i++) add(db, { ttft: 500, ago: 3 * DAY });
  assert.deepEqual((await speedOf(d1, { now: NOW })).network, { p50_ms: 500, n: 20, window: "7d" });
  for (let i = 0; i < DAY_SAMPLE - 1; i++) add(db, { ttft: 200, ago: 1000 });
  assert.equal((await speedOf(d1, { now: NOW })).network.window, "7d", "one short of a day's sample");
  add(db, { ttft: 200, ago: 1000 });
  assert.deepEqual((await speedOf(d1, { now: NOW })).network, { p50_ms: 200, n: DAY_SAMPLE, window: "24h" });
});

test("the fastest route is the lowest true median among endpoints serving now, with enough requests to have one", async () => {
  const { db, d1 } = database();
  for (const e of [{ provider: "fast", name: "cusp-cloud" }, { provider: "slow" }, { provider: "gone", connected: 0 }, { provider: "held", routable: 0 }, { provider: "few" }]) endpoint(db, e);
  for (const ttft of [74, 195, 196, 322, 372, 395]) add(db, { provider: "fast", ttft, ago: 2 * DAY });
  for (const ttft of [500, 600, 700, 800, 900]) add(db, { provider: "slow", ttft, ago: 2 * DAY });
  for (let i = 0; i < 9; i++) for (const provider of ["gone", "held"]) add(db, { provider, ttft: 5, ago: 2 * DAY });
  for (let i = 0; i < MIN_SAMPLE - 1; i++) add(db, { provider: "few", ttft: 5, ago: 2 * DAY });
  for (let i = 0; i < 9; i++) add(db, { provider: "fast", ttft: 1, ago: 2 * DAY, traffic: "internal" });
  assert.deepEqual((await speedOf(d1, { now: NOW })).fastest_route, { model: MODEL, provider: "fast", name: "cusp-cloud", p50_ms: 259, n: 6, window: "7d" });
});

test("a keep-warm request goes to pool nodes that can go cold and have been idle, and is CUSP's to pay", async () => {
  const { db, d1 } = database();
  for (const e of [{ provider: "idle" }, { provider: "used" }, { provider: "cloud", engine: "workers-ai" }, { provider: "outside" }]) endpoint(db, e);
  add(db, { signer: "used", ttft: 300, ago: 60_000 });
  add(db, { signer: "idle", ttft: 300, ago: KEEP_WARM_IDLE_MS + 1 });
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const PROVIDERS = { idFromName: (n: string) => n, get: () => ({ fetch: async (url: string, init: { body: string }) => (sent.push({ url, body: JSON.parse(init.body) as Record<string, unknown> }), new Response("{}")) }) };
  const pool = ["idle", "used", "cloud"].map((signer) => ({ signer, model: MODEL }));
  assert.equal(await keepWarm({ DB: d1, PROVIDERS } as unknown as Env, pool, NOW), 1);
  assert.match(sent[0]!.url, /signer=idle$/);
  const b = sent[0]!.body;
  assert.equal(b.traffic, "warm");
  assert.equal(b.account, WARM_ACCOUNT);
  assert.equal(b.billing, "external", "no buyer's credits are held");
  assert.equal((b.forward as { max_tokens: number }).max_tokens, KEEP_WARM_TOKENS);
  assert.ok(Number(b.ceilingMicro) > 0 && Number(b.ceilingMicro) < 50, `a few micro-USDC, got ${String(b.ceilingMicro)}`);
  assert.ok(verifierAccounts({}).includes(WARM_ACCOUNT), "never organic traffic");
});

test("a node that is busy, loading or without a price gets no keep-warm request", () => {
  const { db } = database();
  endpoint(db, { provider: "n" });
  const r = db.prepare("SELECT * FROM endpoints").get() as unknown as EndpointRow;
  assert.equal(goesCold(r), true);
  assert.equal(goesCold({ ...r, inflight: 1 }), false);
  assert.equal(goesCold({ ...r, phase: "loading" }), false);
  const fees = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };
  assert.ok(keepWarmInput(r, fees, NOW));
  assert.equal(keepWarmInput({ ...r, price_in: null }, fees, NOW), null);
});
