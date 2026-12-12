import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { atLeast, compareRuns } from "../src/bench/canary";
import { economics, percentile, promptOfLength } from "../src/bench/throughput";
import { PinnedTokenizer } from "../src/metering/tokenizer";

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const enc = (o: unknown) => Buffer.from(JSON.stringify(o));

test("economics reproduces SUP 3.4: $24.64/h against $0.098 in / $0.294 out at 3:1 needs about 46,600 tok/s", () => {
  const e = economics(24.64, 0.098, 0.294);
  assert.ok(Math.abs(e.blendedPerM - 0.147) < 1e-12);
  assert.equal(Math.round(e.breakEvenTokensPerSecond), 46561);
  assert.ok(Math.abs(e.monthlyCost - 17987.2) < 1e-6);
  // At the break-even rate, a month of tokens at the blended price pays exactly a month of the node.
  const revenue = (e.breakEvenTokensPerSecond * 3600 * 730 * e.blendedPerM) / 1e6;
  assert.ok(Math.abs(revenue - e.monthlyCost) < 1e-6);
});

test("percentile is nearest-rank and ignores input order", () => {
  const xs = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
  assert.equal(percentile(xs, 50), 5);
  assert.equal(percentile(xs, 90), 9);
  assert.equal(percentile(xs, 99), 10);
  assert.equal(percentile(xs, 0), 1);
  assert.ok(Number.isNaN(percentile([], 50)));
  assert.deepEqual(xs, [5, 1, 4, 2, 3, 10, 9, 8, 7, 6], "input not reordered");
});

const t = (token: string, logprob: number, top: string[] = []) => ({ token, logprob, top: top.map((x) => ({ token: x, logprob: -1 })) });

test("canary comparison: exact match, divergence point, logprob deltas and the top-5 check", () => {
  const ref = [t("a", -0.1), t("b", -0.2), t("c", -0.3), t("d", -0.4)];
  const same = compareRuns(ref, ref.map((x) => ({ ...x })));
  assert.equal(same.exact, true);
  assert.equal(same.prefixShare, 1);
  assert.equal(same.meanAbsDelta, 0);
  assert.equal(same.refInTop5AtDivergence, null);

  const drift = compareRuns(ref, [t("a", -0.15), t("b", -0.1), t("x", -0.5, ["x", "c"]), t("d", -0.4)]);
  assert.equal(drift.exact, false);
  assert.equal(drift.matched, 2);
  assert.equal(drift.prefixShare, 0.5);
  assert.ok(Math.abs(drift.meanAbsDelta - 0.075) < 1e-12);
  assert.equal(drift.refInTop5AtDivergence, true);

  const far = compareRuns(ref, [t("z", -1, ["y"])]);
  assert.equal(far.prefixShare, 0);
  assert.equal(far.refInTop5AtDivergence, false);

  const short = compareRuns(ref, ref.slice(0, 3));
  assert.equal(short.exact, false, "a truncated output is not exact");
  assert.equal(short.refInTop5AtDivergence, null);
});

test("atLeast is the binomial upper tail", () => {
  assert.equal(atLeast(5, 1, 3), 1);
  assert.equal(atLeast(5, 0, 1), 0);
  assert.ok(Math.abs(atLeast(1, 0.3, 1) - 0.3) < 1e-12);
  // P(X >= 3), X ~ Bin(5, 0.5) = (10 + 5 + 1) / 32
  assert.ok(Math.abs(atLeast(5, 0.5, 3) - 0.5) < 1e-12);
  assert.ok(Math.abs(atLeast(10, 0.8333, 6) + atLeast(10, 1 - 0.8333, 5) - 1) < 1e-9, "complement of the lower tail");
});

test("promptOfLength renders to exactly the requested prompt token count through the chat template", () => {
  const words = "Request 0 1 2 3 4 5 6 7 8 9 . Summarise the following text in your own words : The forward market for inference lets providers sell capacity before they serve it A buyer commits to a block of tokens delivery month ; provider posts bond against throughput promises auction clears at uniform price , user assistant";
  const vocab: Record<string, number> = { "[UNK]": 0, "<s>": 1, "</s>": 2 };
  for (const w of words.split(" ")) vocab[w] ??= Object.keys(vocab).length;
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
    chat_template: "{{ bos_token }}{% for m in messages %}{{ m.role }} : {{ m.content }} {{ eos_token }} {% endfor %}{% if add_generation_prompt %}assistant :{% endif %}",
  });
  const pin = (b: Buffer, path: string) => ({ path, sha256: sha256(b), size: b.length });
  const tok = new PinnedTokenizer(
    { manifestRoot: "test", tokenizer: [pin(tokenizerJson, "tokenizer.json"), pin(tokenizerConfig, "tokenizer_config.json")], chatTemplate: { ...pin(tokenizerConfig, "tokenizer_config.json"), source: "tokenizer_config.json" } },
    { tokenizerJsonPath: "tokenizer.json", tokenizerJson, tokenizerConfigPath: "tokenizer_config.json", tokenizerConfig },
  );
  assert.equal(tok.decode([]), "", "no tokens decode to the empty string");
  for (const target of [40, 64, 100]) {
    const p = promptOfLength(tok, target, 7);
    assert.equal(tok.promptIds([{ role: "user", content: p }]).length, target);
    assert.ok(p.startsWith("Request 7."));
  }
  assert.notEqual(promptOfLength(tok, 64, 1), promptOfLength(tok, 64, 2), "prompts are distinct per request");
  assert.throws(() => promptOfLength(tok, 5, 1), /template overhead alone exceeds 5 tokens/);
});
