import assert from "node:assert/strict";
import { test } from "node:test";

import { DatabaseSync } from "node:sqlite";

import { readFileSync } from "node:fs";

import { countRequest, readTotals, settlementRows, splitMargin, ttftMedian } from "../src/network";
import type { OpsReport } from "../src/payments/ops-core";

test("a PaymentsOps pass becomes ledger rows: only sent transactions, with their amounts", () => {
  const report: OpsReport = {
    at: 1_000,
    dryRun: false,
    providers: [],
    channels: 2,
    leg1: [
      { at: 990, kind: "settled", channels: ["A", "B"], signature: "s1", detail: { count: 2, total: "150000" } },
      { at: 991, kind: "sealed_with_voucher", channels: ["C"], signature: "s2", detail: { settled: "70000", cooperative: true } },
      { at: 991, kind: "distributed", channels: ["C"], signature: "s2", detail: { count: 1, final: true } },
      { at: 992, kind: "error", channels: ["D"], detail: { message: "rpc" } },
    ],
    leg2: [
      { kind: "opened", provider: "P", channel: "X", signature: "s3", detail: { deposit: "2000000", salt: "1", voucher: null } },
      { kind: "opened", provider: "Q", channel: "Y", detail: { deposit: "1", adopted: true, voucher: null } },
      { kind: "topped_up", provider: "P", channel: "X", signature: "s4", detail: { added: "500000", deposit: "2500000", voucher: null } },
      { kind: "distributed", provider: "P", channel: "X", signature: "s5", detail: { settled: "40000", refunded: "2460000" } },
      { kind: "missing", provider: "R", channel: "Z", detail: { misses: 1 } },
    ],
  };
  assert.deepEqual(
    settlementRows(report).map((r) => [r.signature, r.kind, r.leg, r.channels, r.channel, r.amount_micro]),
    [
      ["s1", "settled", 1, 2, null, "150000"],
      ["s2", "sealed_with_voucher", 1, 1, "C", "70000"],
      ["s3", "opened", 2, 1, "X", "2000000"],
      ["s4", "topped_up", 2, 1, "X", "500000"],
      ["s5", "distributed", 2, 1, "X", "40000"],
    ],
  );
});

test("the margin above the providers' share splits into CUSP's fee and the developers' share", () => {
  assert.deepEqual(splitMargin(1_000n, { feeBps: 500, devShareBps: 400, royaltyBps: 100 }), { fees: 500n, dev: 500n });
  assert.deepEqual(splitMargin(999n, { feeBps: 200, devShareBps: 100, royaltyBps: 0 }), { fees: 666n, dev: 333n });
  assert.deepEqual(splitMargin(0n, { feeBps: 200, devShareBps: 100, royaltyBps: 0 }), { fees: 0n, dev: 0n });
  assert.deepEqual(splitMargin(10n, { feeBps: 0, devShareBps: 0, royaltyBps: 0 }), { fees: 0n, dev: 0n });
});

/** Just enough of D1 over an in-memory SQLite database for read queries. */
function sqliteD1(rows: { status: string; ttft_ms: number | null; created_at: number }[]): D1Database {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE requests (status TEXT NOT NULL, ttft_ms INTEGER, created_at INTEGER NOT NULL, traffic TEXT)");
  const ins = db.prepare("INSERT INTO requests (status, ttft_ms, created_at) VALUES (?, ?, ?)");
  for (const r of rows) ins.run(r.status, r.ttft_ms, r.created_at);
  const prepare = (sql: string) => {
    let args: (string | number | null)[] = [];
    const stmt = {
      bind: (...a: (string | number | null)[]) => ((args = a), stmt),
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
    };
    return stmt;
  };
  return { prepare } as unknown as D1Database;
}

test("the first-token median reads answered requests only, in the window asked for", async () => {
  const day = 86_400_000;
  const now = 10 * day;
  const db = sqliteD1([
    { status: "ok", ttft_ms: 300, created_at: now - 1000 },
    { status: "ok", ttft_ms: 500, created_at: now - 2000 },
    { status: "ok", ttft_ms: 400, created_at: now - 3000 },
    { status: "error", ttft_ms: 9000, created_at: now - 4000 },
    { status: "ok", ttft_ms: null, created_at: now - 5000 },
    { status: "ok", ttft_ms: 2000, created_at: now - 3 * day },
  ]);
  assert.deepEqual(await ttftMedian(db, now - day), { p50_ms: 400, n: 3 });
  // All time adds the older request: four values, so the two middle ones are averaged.
  assert.deepEqual(await ttftMedian(db, null), { p50_ms: 450, n: 4 });
  assert.deepEqual(await ttftMedian(db, now), { p50_ms: null, n: 0 });
});

test("all-time counters: seeded from the log, one count per request id, tokens served from answered requests only", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  db.prepare("INSERT INTO requests (id, account, model, status, billed_micro, prompt_tokens, completion_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("a", "u", "m", "ok", "10", 100, 50, 1000);
  db.prepare("INSERT INTO requests (id, account, model, status, billed_micro, prompt_tokens, completion_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("b", "u", "m", "provider_error", "0", 30, null, 2000);
  db.exec(readFileSync(new URL("../migrations/0016_network_totals.sql", import.meta.url), "utf8"));
  const d1 = {
    prepare: (sql: string) => {
      let args: (string | number | null)[] = [];
      const stmt = {
        bind: (...a: (string | number | null)[]) => ((args = a), stmt),
        first: async () => db.prepare(sql).get(...args) ?? null,
        run: async () => db.prepare(sql).run(...args),
      };
      return stmt;
    },
  } as unknown as D1Database;
  assert.deepEqual(await readTotals(d1), { requests: 2, ok: 1, prompt_tokens: 130, completion_tokens: 50, tokens_served: 150, billed_micro: 10, since: 1000 });

  // A new answered request counts once, before its row is written; writing the same id again adds nothing.
  const add = async (id: string) => {
    await (countRequest(d1, { id, ok: true, promptTokens: 20, completionTokens: 5, billedMicro: 3n, at: 500 }) as unknown as { run(): Promise<unknown> }).run();
    db.prepare("INSERT OR REPLACE INTO requests (id, account, model, status, billed_micro, prompt_tokens, completion_tokens, created_at) VALUES (?, 'u', 'm', 'ok', '3', 20, 5, 500)").run(id);
  };
  await add("c");
  await add("c");
  assert.deepEqual(await readTotals(d1), { requests: 3, ok: 2, prompt_tokens: 150, completion_tokens: 55, tokens_served: 175, billed_micro: 13, since: 500 });
});
