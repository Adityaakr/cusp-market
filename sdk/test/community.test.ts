import assert from "node:assert/strict";
import { test } from "node:test";

import { communityIdProblem, slugify, speedLabel } from "../src/community";

test("a community id is handle/slug in the program's characters, and never a lab's name", () => {
  for (const ok of ["ada/qwen3.5-27b-uncensored-q4_k_m", "a/b", "node-2bzc2g/my.model"]) assert.equal(communityIdProblem(ok), null, ok);
  for (const [bad, why] of [["model", /your-handle/], ["a/b/c", /your-handle/], ["Ada/x", /handle/], ["-a/x", /handle/], ["ada/", /model name/], ["ada/x y", /model name/], ["qwen/qwen3-8b", /reserved/], ["cusp/auto", /reserved/], [`ada/${"x".repeat(61)}`, /64/]] as const) assert.match(communityIdProblem(bad) ?? "", why, bad);
});

test("any file name becomes a usable slug", () => {
  assert.equal(slugify("Qwen3.5-27B Uncensored (HauhauCS)-Q4_K_M", 40), "qwen3.5-27b-uncensored-hauhaucs-q4_k_m");
  assert.equal(slugify("  __Ünï côde__ ", 40), "u-ni-co-de");
  assert.equal(slugify("ab-cd", 3), "ab");
  assert.equal(slugify("Ada L.", 24, "handle"), "ada-l");
  assert.equal(slugify("模型", 24), "");
});

test("speed words", () => assert.deepEqual([4, 10, 39.9, 40].map(speedLabel), ["Slow", "Steady", "Steady", "Fast"]));
