import assert from "node:assert/strict";
import { test } from "node:test";
import { speedFigure, SLOW_FIRST_TOKEN_MS } from "./speed.ts";

const network = { p50_ms: 609, n: 31, window: "7d" as const };
const fastest_route = { model: "openai/gpt-oss-20b", provider: "P", name: "cusp-cloud", p50_ms: 259, n: 6, window: "7d" as const };

test("the fastest route leads, named, with its window and count, and the whole network beside it", () => {
  const f = speedFigure({ network, fastest_route }, () => "GPT-OSS 20B")!;
  assert.deepEqual([f.ms, f.n, f.title, f.window, f.route, f.slow], [259, 6, "Fastest route, median first token", "last 7 days", "GPT-OSS 20B on cusp-cloud", false]);
  assert.match(f.detail, /^GPT-OSS 20B on cusp-cloud: median 259 ms over 6 requests, last 7 days\. Whole network: median 609 ms over 31 requests, last 7 days\. Timed at the provider/);
});

test("without a route the figure is the whole network's and says so; with no measurement there is none", () => {
  const f = speedFigure({ network: { p50_ms: 1200.4, n: 1, window: "all" }, fastest_route: null })!;
  assert.deepEqual([f.ms, f.title, f.window, f.route, f.slow], [1200, "Network median first token", "all time", null, true]);
  assert.match(f.detail, /1,200 ms over 1 request, all time/);
  assert.equal(speedFigure({ network: { p50_ms: null, n: 0, window: "all" }, fastest_route: null }), null);
  assert.equal(speedFigure(null), null);
});

test("a figure is slow only above the threshold", () => {
  const at = (p50_ms: number) => speedFigure({ network, fastest_route: { ...fastest_route, p50_ms } })!.slow;
  assert.deepEqual([at(SLOW_FIRST_TOKEN_MS), at(SLOW_FIRST_TOKEN_MS + 1)], [false, true]);
});
