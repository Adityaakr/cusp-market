/** `GET /v1/provider-insights`: measured speed by device class and the last day's demand, per catalogue model. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { providerInsights } from "../src/catalog/insights";
import type { EndpointRow } from "../src/directory/endpoints";

const NOW = 1_800_000_000_000;
const STALE = 12 * 60_000;
const row = (over: Partial<EndpointRow>): EndpointRow => ({ signer: "s1", provider: "p1", model: "qwen/qwen3-8b", price_out: "200000", connected: 1, routable: 1, last_seen: NOW - 1000, tps_p50: 30, gpu_class: "apple-m5-24gb", community: 0, ...over }) as EndpointRow;

test("speed is the median per device class over nodes seen in the last 7 days; demand and prices come with it", () => {
  const rows = [
    row({ signer: "a", tps_p50: 30 }),
    row({ signer: "b", tps_p50: 34 }),
    row({ signer: "c", tps_p50: 90, gpu_class: "rtx-4090-24gb", price_out: "150000" }),
    row({ signer: "old", tps_p50: 5, last_seen: NOW - 8 * 86_400_000 }),
    row({ signer: "untimed", tps_p50: null }),
    row({ signer: "offline", connected: 0, tps_p50: 31, price_out: "1" }),
    row({ signer: "mine", community: 1, tps_p50: 999 }),
    row({ signer: "x", model: "qwen/qwen3-4b", tps_p50: 60 }),
  ];
  const [q8, q4] = providerInsights(["qwen/qwen3-8b", "qwen/qwen3-4b"], rows, [{ model: "qwen/qwen3-8b", requests: 120, completion_tokens: 54_000 }], NOW, STALE);
  assert.deepEqual(q8!.measured, [
    { gpu_class: "apple-m5-24gb", nodes: 3, tps_p50: 31 },
    { gpu_class: "rtx-4090-24gb", nodes: 1, tps_p50: 90 },
  ]);
  assert.equal(q8!.live_nodes, 4, "connected, routable and fresh; the community row is not the catalogue model");
  assert.deepEqual(q8!.price_out_micro, { lowest: "150000", median: "200000" });
  assert.deepEqual([q8!.paid_requests_7d, q8!.paid_completion_tokens_7d], [120, 54_000]);
  assert.deepEqual([q4!.paid_requests_7d, q4!.paid_completion_tokens_7d, q4!.measured.length], [0, 0, 1]);
});

test("a model nobody serves has no measurements, no price and no demand", () => {
  const [g] = providerInsights(["google/gemma-4-26b-a4b-it"], [], [], NOW, STALE);
  assert.deepEqual(g, { model: "google/gemma-4-26b-a4b-it", measured: [], paid_requests_7d: 0, paid_completion_tokens_7d: 0, live_nodes: 0, price_out_micro: null });
});
