import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { charge, meter } from "../src/metering/meter";
import { blockHashes, PrefixCache } from "../src/metering/prefix-cache";
import { checkPin, PinMismatchError, PinnedTokenizer } from "../src/metering/tokenizer";

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const enc = (o: unknown) => Buffer.from(JSON.stringify(o));

// A tiny but real tokenizer.json (WordLevel over whitespace-split words), so these tests need no network.
const vocab: Record<string, number> = { "[UNK]": 0, "<s>": 1, "</s>": 2 };
for (const w of "hello world the market clears at a uniform price user assistant : you are helpful".split(" ")) vocab[w] ??= Object.keys(vocab).length;
const tokenizerJson = enc({
  version: "1.0",
  added_tokens: [
    { id: 1, content: "<s>", single_word: false, lstrip: false, rstrip: false, normalized: false, special: true },
    { id: 2, content: "</s>", single_word: false, lstrip: false, rstrip: false, normalized: false, special: true },
  ],
  normalizer: null,
  pre_tokenizer: { type: "Whitespace" },
  post_processor: null,
  decoder: null,
  model: { type: "WordLevel", vocab, unk_token: "[UNK]" },
});
const tokenizerConfig = enc({
  bos_token: "<s>",
  eos_token: "</s>",
  chat_template: "{{ bos_token }}{% for m in messages %}{% set x = dict(m, tag='t') %}{{ x.role }} : {{ x.content }} {{ eos_token }} {% endfor %}{% if add_generation_prompt %}assistant :{% endif %}",
});
const manifest = {
  manifestRoot: "test",
  tokenizer: [
    { path: "tokenizer.json", sha256: sha256(tokenizerJson), size: tokenizerJson.length },
    { path: "tokenizer_config.json", sha256: sha256(tokenizerConfig), size: tokenizerConfig.length },
  ],
  chatTemplate: { path: "tokenizer_config.json", sha256: sha256(tokenizerConfig), size: tokenizerConfig.length, source: "tokenizer_config.json" as const },
};
const files = { tokenizerJsonPath: "tokenizer.json", tokenizerJson, tokenizerConfigPath: "tokenizer_config.json", tokenizerConfig };

test("a pinned tokenizer loads only the exact bytes the manifest pins", () => {
  const tok = new PinnedTokenizer(manifest, files);
  assert.deepEqual(tok.encode("hello world"), [vocab.hello, vocab.world]);
  assert.equal(tok.count("the market clears at a uniform price"), 7);
  assert.equal(tok.count("hello zebra"), 2, "unknown words still count as tokens");
  const tampered = enc({ ...JSON.parse(tokenizerJson.toString()), normalizer: { type: "Lowercase" } });
  assert.throws(() => new PinnedTokenizer(manifest, { ...files, tokenizerJson: tampered }), PinMismatchError);
  assert.throws(() => checkPin(manifest.tokenizer, "vocab.json", tokenizerJson), /not pinned/);
});

test("prompt tokens come from the model's own chat template, rendered with dict() and the special tokens", () => {
  const tok = new PinnedTokenizer(manifest, files);
  const prompt = tok.renderPrompt([{ role: "user", content: "hello world" }]);
  assert.equal(prompt, "<s>user : hello world </s> assistant :");
  assert.deepEqual(tok.promptIds([{ role: "user", content: "hello world" }]), [1, vocab.user, vocab[":"], vocab.hello, vocab.world, 2, vocab.assistant, vocab[":"]]);
});

test("meter bills the lower count, allows one end token on finished generations, and flags inflation", () => {
  // E3: engine = gateway + 1 on "stop", equal on "length".
  assert.deepEqual(meter({ prompt: 23, completion: 18 }, { prompt: 23, completion: 17, cachedPrompt: 0 }, "stop").billed, { prompt: 23, cachedPrompt: 0, uncachedPrompt: 23, completion: 18 });
  assert.equal(meter({ prompt: 23, completion: 18 }, { prompt: 23, completion: 17, cachedPrompt: 0 }, "length").billed.completion, 17);
  const inflated = meter({ prompt: 1_000, completion: 600 }, { prompt: 900, completion: 500, cachedPrompt: 0 }, "stop");
  assert.deepEqual(inflated.billed, { prompt: 900, cachedPrompt: 0, uncachedPrompt: 900, completion: 501 });
  assert.deepEqual(inflated.flags, ["prompt_inflated", "completion_inflated"]);
  assert.deepEqual(inflated.disallowed, { prompt: 100, completion: 99 });
  // Small differences are billed down but not flagged: max(1%, 32 tokens).
  assert.deepEqual(meter({ prompt: 130, completion: 40 }, { prompt: 100, completion: 30, cachedPrompt: 0 }, "stop").flags, []);
  const under = meter({ prompt: 90, completion: 10 }, { prompt: 100, completion: 30, cachedPrompt: 0 }, "stop");
  assert.deepEqual([under.billed.prompt, under.billed.completion, under.flags], [90, 10, ["provider_under_reports"]]);
  assert.throws(() => meter({ prompt: -1, completion: 0 }, { prompt: 0, completion: 0, cachedPrompt: 0 }, "stop"), /non-negative/);
});

test("the cache meter uses the gateway's own count, whatever the provider reports", () => {
  const m = meter({ prompt: 366, completion: 27, cachedPrompt: 10 }, { prompt: 366, completion: 26, cachedPrompt: 247 }, "stop");
  assert.deepEqual(m.billed, { prompt: 366, cachedPrompt: 247, uncachedPrompt: 119, completion: 27 });
  assert.deepEqual(m.flags, ["cache_mismatch"]);
  // $0.10 in, $0.01 cached, $0.30 out per 1M: 119×0.10 + 247×0.01 + 27×0.30 = 22.47 micro-dollars → 23 (rounded up once).
  assert.equal(charge(m, { inputPerM: 100_000n, cachedInputPerM: 10_000n, outputPerM: 300_000n }), 23n);
});

test("prefix cache: block hashes chain, hits need the whole prefix, and the last token is never cached", () => {
  const ids = Array.from({ length: 40 }, (_, i) => i);
  assert.equal(blockHashes(ids, 16).length, 2, "only full blocks");
  assert.notEqual(blockHashes([1, ...ids.slice(1)], 16)[1], blockHashes(ids, 16)[1], "a change early changes every later block");
  let t = 0;
  const c = new PrefixCache({ blockTokens: 16, minCachedTokens: 0, ttlMs: 1_000, refreshOnHit: true, maxBlocksPerScope: 100 }, () => t);
  assert.equal(c.observe("a", ids), 0, "first sight");
  assert.equal(c.observe("a", [...ids, 99, 98]), 32, "two full blocks");
  assert.equal(c.observe("b", ids), 0, "scopes are isolated");
  assert.equal(c.observe("a", ids.slice(0, 32)), 16, "an entirely cached prompt still computes its last block");
  t = 900;
  assert.equal(c.observe("a", ids), 32, "within TTL");
  t = 1_800;
  assert.equal(c.observe("a", ids), 32, "the hit at 900 refreshed the TTL");
  t = 5_000;
  assert.equal(c.observe("a", ids), 0, "expired");
  c.sweep();
});

test("prefix cache: no refresh on hit, minimum prefix, per-token blocks, and bounded memory", () => {
  let t = 0;
  const noRefresh = new PrefixCache({ blockTokens: 4, minCachedTokens: 0, ttlMs: 1_000, refreshOnHit: false, maxBlocksPerScope: 100 }, () => t);
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  noRefresh.observe("s", ids);
  t = 900;
  assert.equal(noRefresh.observe("s", ids), 8);
  t = 1_100;
  assert.equal(noRefresh.observe("s", ids), 0, "first-write TTL");
  const min = new PrefixCache({ blockTokens: 4, minCachedTokens: 1_024, ttlMs: 1_000, refreshOnHit: true, maxBlocksPerScope: 100 }, () => 0);
  min.observe("s", ids);
  assert.equal(min.observe("s", ids), 0, "under the provider's minimum cacheable prefix");
  // llama.cpp reuses any matching prefix: block size 1, as in the E3 run (cached = previous prompt length).
  const tokenwise = new PrefixCache({ blockTokens: 1, minCachedTokens: 0, ttlMs: 1_000, refreshOnHit: true, maxBlocksPerScope: 1_000 }, () => 0);
  tokenwise.observe("s", [5, 6, 7]);
  assert.equal(tokenwise.observe("s", [5, 6, 7, 8, 9]), 3);
  const small = new PrefixCache({ blockTokens: 1, minCachedTokens: 0, ttlMs: 1_000, refreshOnHit: true, maxBlocksPerScope: 3 }, () => 0);
  small.observe("s", [1, 2, 3, 4, 5]);
  assert.equal(small.blocks("s"), 3);
  assert.equal(small.observe("s", [1, 2, 3, 4, 5, 6]), 0, "evicted early blocks break the chain");
});

test("the recorded E3 run against llama.cpp agrees with these rules (measurement in docs/measurements.md)", () => {
  const url = new URL("../../docs/measurements/e3-metering-qwen3-8b.json", import.meta.url);
  const run = JSON.parse(readFileSync(url, "utf8")) as {
    rows: { finish: string; engine: { prompt: number; completion: number; cached: number | null }; gateway: { prompt: number; completion: number; cached: number } }[];
  };
  assert.ok(run.rows.length >= 15);
  for (const r of run.rows) {
    assert.equal(r.engine.prompt, r.gateway.prompt);
    assert.equal(r.engine.completion - r.gateway.completion, r.finish === "length" ? 0 : 1);
    const m = meter({ prompt: r.engine.prompt, completion: r.engine.completion }, { prompt: r.gateway.prompt, completion: r.gateway.completion, cachedPrompt: r.gateway.cached }, r.finish);
    assert.deepEqual([m.billed.prompt, m.billed.completion], [r.engine.prompt, r.engine.completion]);
  }
});
