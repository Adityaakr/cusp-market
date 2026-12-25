/** The probation cap's meter (verifier/probation-cap.ts): what is routed in a day never passes 20 × stake. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { MemoryStorage } from "../src/payments/storage";
import { DAY_MS, ProbationCapCore, reservationId } from "../src/verifier/probation-cap";

const NOW = Date.UTC(2026, 11, 25, 12);
const LATER = 60_000;

function meter(spent = 0n, storage = new MemoryStorage()) {
  const clock = { now: NOW };
  const seeded: number[] = [];
  const core = new ProbationCapCore(storage, async (midnight) => (seeded.push(midnight), spent), () => clock.now);
  return { core, clock, seeded, storage };
}

test("requests running at once cannot pass the cap together, though none of them is in the log yet", async () => {
  // The preview's case: a cap of 100 micro-USDC, 90 of it used, and five requests of up to 9 within one cache window.
  const { core } = meter(90n);
  const got = await Promise.all([1, 2, 3, 4, 5].map((i) => core.reserve(`r${i}`, "9", "100", NOW + LATER)));
  assert.deepEqual(got.map((r) => r.ok), [true, false, false, false, false]);
  assert.deepEqual(got[1], { ok: false, leftMicro: "1" });
});

test("a run of requests, each billed under its hold, stops at the cap", async () => {
  const { core } = meter();
  let billed = 0;
  let refused = 0;
  for (let i = 0; i < 40; i++) {
    if (!(await core.reserve(`r${i}`, "10", "100", NOW + LATER)).ok) {
      refused++;
      continue;
    }
    await core.settle(`r${i}`, "9", NOW);
    billed += 9;
  }
  assert.equal(billed, 99);
  assert.equal(refused, 29);
});

test("a request that fails gives its share back, and one whose end is never reported gives it back after its deadline", async () => {
  const { core, clock } = meter();
  assert.ok((await core.reserve("failed", "100", "100", NOW + LATER)).ok);
  assert.equal((await core.reserve("next", "1", "100", NOW + LATER)).ok, false);
  await core.settle("failed", "0", NOW);
  assert.ok((await core.reserve("lost", "100", "100", NOW + LATER)).ok);
  clock.now = NOW + LATER;
  assert.ok((await core.reserve("next", "100", "100", clock.now + LATER)).ok);
});

test("the end of a request on one node leaves the reservation of its next node alone", async () => {
  const { core } = meter();
  assert.ok((await core.reserve(reservationId("r", "node-1"), "50", "100", NOW + LATER)).ok);
  assert.ok((await core.reserve(reservationId("r", "node-2"), "50", "100", NOW + LATER)).ok);
  await core.settle(reservationId("r", "node-1"), "0", NOW);
  await core.settle(reservationId("r", "node-1"), "0", NOW);
  assert.deepEqual(await core.reserve("other", "51", "100", NOW + LATER), { ok: false, leftMicro: "50" });
});

test("the day starts from the request log, once, survives a restart, and starts again at 00:00 UTC", async () => {
  const { core, clock, seeded, storage } = meter(40n);
  assert.ok((await core.reserve("a", "60", "100", NOW + LATER)).ok);
  await core.settle("a", "60", NOW);
  assert.deepEqual(seeded, [Math.floor(NOW / DAY_MS) * DAY_MS]);
  const restarted = meter(40n, storage);
  assert.deepEqual(await restarted.core.reserve("b", "1", "100", NOW + LATER), { ok: false, leftMicro: "0" });
  assert.deepEqual(restarted.seeded, []);

  // Accepted before midnight and billed after it: it counts for the day it was accepted, as in the log.
  clock.now = Math.ceil(NOW / DAY_MS) * DAY_MS + 1;
  const tomorrow = meter(0n, storage);
  tomorrow.clock.now = clock.now;
  assert.ok((await tomorrow.core.reserve("c", "10", "100", clock.now + LATER)).ok);
  await tomorrow.core.settle("late", "60", NOW);
  assert.deepEqual(await tomorrow.core.reserve("d", "91", "100", clock.now + LATER), { ok: false, leftMicro: "90" });
});

test("no stake means no cap to take from, even for a request that costs nothing", async () => {
  assert.deepEqual(await meter().core.reserve("free", "0", "0", NOW + LATER), { ok: false, leftMicro: "0" });
});
