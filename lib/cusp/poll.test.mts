import assert from "node:assert/strict";
import { test } from "node:test";

import { IDLE_AFTER_MS, poll, updatedText, type PollWindow } from "./poll.ts";

/** A window with a hand-turned clock. */
function fake() {
  let now = 1_000_000;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const on = new Map<string, Set<() => void>>();
  const target = { addEventListener: (t: string, f: () => void) => void (on.get(t) ?? on.set(t, new Set()).get(t)!).add(f), removeEventListener: (t: string, f: () => void) => void on.get(t)?.delete(f) };
  const w = { ...target, document: { visibilityState: "visible", ...target }, setTimeout: (fn: () => void, ms: number) => (timers.set(++id, { at: now + ms, fn }), id), clearTimeout: (t: unknown) => void timers.delete(t as number) };
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  return {
    w: w as PollWindow & typeof w,
    now: () => now,
    emit: async (t: string) => (on.get(t)?.forEach((f) => f()), settle()),
    listeners: () => [...on.values()].reduce((n, s) => n + s.size, 0),
    async pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = Math.max(now, next[1].at);
        timers.delete(next[0]);
        next[1].fn();
        await settle();
      }
      now = end;
    },
  };
}

test("asks on time, stops while hidden, asks once when looked at again", async () => {
  const f = fake();
  let n = 0;
  const stop = poll(async () => (n++, true), 5000, f.w, f.now);
  await f.pass(15_000);
  assert.equal(n, 3);
  f.w.document.visibilityState = "hidden";
  await f.emit("visibilitychange");
  await f.pass(600_000);
  assert.ok(n <= 4, "at most the read already due");
  const before = n;
  f.w.document.visibilityState = "visible";
  await f.emit("visibilitychange");
  await f.emit("focus");
  await f.pass(0);
  assert.equal(n, before + 1);
  await f.pass(5000);
  assert.equal(n, before + 2);
  stop();
  await f.pass(60_000);
  assert.deepEqual([n, f.listeners()], [before + 2, 0]);
});

test("reads never overlap, failures back off, and an untouched page slows down", async () => {
  const f = fake();
  let open = 0;
  let most = 0;
  let release = () => {};
  const stop = poll(() => (open++, (most = Math.max(most, open)), new Promise((r) => (release = () => (open--, r(true))))), 1000, f.w, f.now);
  await f.pass(5000);
  await f.emit("focus");
  await f.pass(5000);
  assert.equal(most, 1);
  release();
  stop();

  const g = fake();
  const at: number[] = [];
  let ok = false;
  poll(async () => (at.push(g.now()), ok), 5000, g.w, g.now);
  await g.pass(200_000);
  const gaps = at.slice(1).map((t, i) => t - at[i]!);
  assert.deepEqual(gaps.slice(0, 5), [10_000, 20_000, 40_000, 60_000, 60_000]);
  ok = true;
  await g.pass(60_000);
  await g.pass(IDLE_AFTER_MS);
  at.length = 0;
  await g.pass(60_000);
  assert.equal(at.length, 3, "every 20 s once nobody touched the page for five minutes");
  await g.emit("pointermove");
  await g.pass(15_000);
  assert.ok(at.length >= 6, "back to every 5 s");
});

test("the updated text counts seconds, then minutes", () => {
  assert.deepEqual([undefined, 100_000, 96_000, 41_000, 0].map((t) => updatedText(t, 100_000)), [null, "Updated just now", "Updated 4s ago", "Updated 59s ago", null]);
  assert.equal(updatedText(1000, 181_000), "Updated 3m ago");
});
