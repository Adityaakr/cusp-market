import assert from "node:assert/strict";
import { test } from "node:test";
import { rulerLanes } from "./ruler.ts";

test("ruler labels that would overlap drop to the next free lane", () => {
  // prompt read at 120-220px, first token at 150-280px: they overlap, so first token takes lane 1.
  assert.deepEqual(rulerLanes([{ left: 120, right: 220 }, { left: 150, right: 280 }]), [0, 1]);
  // Far apart: one lane.
  assert.deepEqual(rulerLanes([{ left: 0, right: 80 }, { left: 300, right: 400 }]), [0, 0]);
  // Three close marks: three lanes; a fourth clear of the first returns to lane 0.
  assert.deepEqual(rulerLanes([{ left: 0, right: 100 }, { left: 20, right: 120 }, { left: 40, right: 140 }, { left: 200, right: 260 }]), [0, 1, 2, 0]);
  // The gap counts: 5px apart with a 10px gap is a collision.
  assert.deepEqual(rulerLanes([{ left: 0, right: 100 }, { left: 105, right: 200 }]), [0, 1]);
});
