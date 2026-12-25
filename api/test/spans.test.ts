import assert from "node:assert/strict";
import { test } from "node:test";

import { Spans, serverTiming } from "../src/spans";

test("spans: each step is timed from the request's start, one that fails too, and the header leads with the whole", async () => {
  let t = 1_000;
  const spans = new Spans(990, () => t);
  await spans.time("key", async () => void (t += 40));
  await assert.rejects(spans.time("hold", async () => {
    t += 25;
    throw new Error("refused");
  }));
  assert.deepEqual(spans.list, [["key", 10, 40], ["hold", 50, 25]]);
  assert.equal(serverTiming(spans.list, 80), "gateway;dur=80, key;dur=40, hold;dur=25");
});
