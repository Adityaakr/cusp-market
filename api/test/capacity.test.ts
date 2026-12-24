import assert from "node:assert/strict";
import { test } from "node:test";

import { HOLD_MS, planCapacity, readyInSecs, slotsFor, type CapacityInput } from "../src/capacity/plan";

const MIN = 60_000;
const NOW = 1_800_000_000_000;
/** A window with `x` requests in flight on average, each taking `latency` ms. */
const load = (x: number, windowMs: number, latency = 6_000) => ({ requests: Math.round((x * windowMs) / latency), busyMs: x * windowMs, windowMs });
const none = (windowMs: number) => load(0, windowMs);

function input(over: Partial<CapacityInput> = {}): CapacityInput {
  return { recent: none(10 * MIN), shed: 0, history: [none(45 * MIN)], requests24h: 0, ready: [], loading: [], coldStartsMs: [], previous: null, now: NOW, ...over };
}

test("a model nobody asks for keeps nothing warm; one request a day keeps one node; a popular one keeps two", () => {
  assert.equal(planCapacity(input()).desiredNodes, 0);
  assert.equal(planCapacity(input()).reason, "idle");
  assert.equal(planCapacity(input({ requests24h: 1 })).desiredNodes, 1);
  const popular = planCapacity(input({ requests24h: 5_000, ready: [16] }));
  assert.equal(popular.desiredNodes, 2);
  assert.equal(popular.reason, "warm_floor");
  assert.equal(popular.shortfallNodes, 1);
});

test("nodes for the current load leave headroom above the mean", () => {
  assert.equal(slotsFor(0), 0);
  assert.equal(slotsFor(25), 35); // 25 + 2 * 5
  const p = planCapacity(input({ recent: load(25, 10 * MIN), requests24h: 9_000, ready: [8, 8] }));
  assert.equal(p.targetSlots, 35);
  assert.equal(p.desiredNodes, 6); // 35 / (8 * 0.8) = 5.47
  assert.equal(p.shortfallNodes, 4);
  assert.equal(p.reason, "current_load");
});

test("pre-scaling: yesterday's burst raises the target before today's starts", () => {
  const quiet = input({ recent: load(1, 10 * MIN), requests24h: 9_000, ready: [8, 8] });
  assert.equal(planCapacity(quiet).desiredNodes, 2);
  const p = planCapacity({ ...quiet, history: [load(25, 45 * MIN), none(45 * MIN)] });
  assert.equal(p.desiredNodes, 6);
  assert.equal(p.reason, "expected_peak");
});

test("requests turned away count as load, even when nothing was served", () => {
  const p = planCapacity(input({ shed: 600 }));
  // 600 requests in 10 minutes at the assumed 8 s each: 8 in flight.
  assert.equal(p.expectedConcurrency, 8);
  assert.ok(p.desiredNodes >= 2);
  assert.equal(p.readyNodes, 0);
  assert.equal(p.shortfallNodes, p.desiredNodes);
});

test("nodes already loading are not ordered twice", () => {
  const p = planCapacity(input({ recent: load(25, 10 * MIN), requests24h: 9_000, ready: [8, 8], loading: [8, 8, 8, 8] }));
  assert.equal(p.desiredNodes, 6);
  assert.equal(p.loadingNodes, 4);
  assert.equal(p.shortfallNodes, 0);
});

test("a raised target is held through a lull, then falls", () => {
  const lull = input({ requests24h: 9_000, ready: [8, 8], previous: { desiredNodes: 6, raisedAt: NOW - HOLD_MS + 1 } });
  assert.equal(planCapacity(lull).desiredNodes, 6);
  assert.equal(planCapacity(lull).reason, "holding");
  assert.equal(planCapacity({ ...lull, now: NOW + 1 }).desiredNodes, 2);
});

test("the target never falls as load rises, and its slots always cover the mean load", () => {
  let last = 0;
  for (let x = 0; x <= 400; x += 3) {
    for (const cap of [1, 4, 16, 64]) {
      const p = planCapacity(input({ recent: load(x, 10 * MIN), ready: [cap] }));
      assert.ok(p.desiredNodes * cap >= x, `load ${x}, capacity ${cap}`);
      if (cap === 16) {
        assert.ok(p.desiredNodes >= last);
        last = p.desiredNodes;
      }
    }
  }
});

test("time until a loading node is ready", () => {
  assert.equal(readyInSecs([], 60_000, NOW), null);
  assert.equal(readyInSecs([{ since: NOW - 20_000, coldStartMs: 90_000 }], null, NOW), 70);
  assert.equal(readyInSecs([{ since: NOW - 20_000, coldStartMs: null }], 50_000, NOW), 30, "falls back to its peers' median");
  assert.equal(readyInSecs([{ since: NOW - 500_000, coldStartMs: 90_000 }], null, NOW), 5, "never promises the past");
});
