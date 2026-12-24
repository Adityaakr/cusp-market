/** Key rules in the forms and the /agents builder: reading what is typed, and saying what the gateway would do. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { draftOf, fromMicroText, NO_RULES, outcome, readDraft, rulesFromHash, rulesHref, rulesText, setRules, toMicro } from "./key-rules.ts";

const QWEN8 = "qwen/qwen3-8b";
const QWEN4 = "qwen/qwen3-4b";
const OSS = "openai/gpt-oss-20b";
const GEMMA = "google/gemma-4-26b-a4b-it";
const m = (id: string, endpoints: number, prompt: string | null, completion: string | null) => ({ id, cusp: { endpoints, pricing: { prompt, completion } } }) as never;
const live = [m(QWEN8, 1, "0.0515", "0.206"), m(QWEN4, 0, null, null), m(OSS, 1, "0.0515", "0.206"), m(GEMMA, 1, "0.103", "0.309")];
const rules = (d: Partial<typeof NO_RULES>) => readDraft({ ...NO_RULES, ...d }).rules;

test("money is exact both ways", () => {
  for (const [usdc, micro] of [["0.25", "250000"], ["5", "5000000"], ["0.000001", "1"], ["12.5", "12500000"]] as const) {
    assert.equal(toMicro(usdc), micro);
    assert.equal(fromMicroText(micro), usdc);
  }
  assert.equal(fromMicroText(null), "");
});

test("a draft becomes the gateway's fields; a bad amount is an error, not a missing rule", () => {
  const d = { daily: "0.5", total: "5", allowed: [QWEN8], maxIn: "", maxOut: "0.3", backup: GEMMA };
  const { rules: r, errors } = readDraft(d);
  assert.deepEqual(errors, {});
  assert.deepEqual(r, { daily_cap_micro: "500000", total_cap_micro: "5000000", allowed_models: [QWEN8], max_price: { prompt: null, completion: 0.3 }, backup_model: GEMMA });
  assert.deepEqual(draftOf(r), d);
  assert.deepEqual(setRules(r).max_price, { completion: 0.3 });
  assert.deepEqual(setRules(rules({})), {});
  for (const bad of ["abc", "-1", "0", "1.2345678", "1e3"]) assert.ok(readDraft({ ...NO_RULES, daily: bad }).errors.daily, bad);
  assert.deepEqual(rulesText(r), ["0.50 USDC a day", "5 USDC in total", `only ${QWEN8}`, "at most $0.3 out per 1M", `backup ${GEMMA}`]);
});

test("what a request gets matches the gateway's rules (api/test/key-policy.test.ts)", () => {
  assert.deepEqual(outcome(rules({}), QWEN8, live), { kind: "answers" });
  assert.deepEqual(outcome(rules({ allowed: [QWEN8] }), GEMMA, live), { kind: "refused", code: "model_not_allowed" });
  assert.deepEqual(outcome(rules({ allowed: [QWEN8], backup: GEMMA }), GEMMA, live), { kind: "answers" }, "the backup may be asked for");
  assert.deepEqual(outcome(rules({ backup: OSS }), QWEN4, live), { kind: "falls_back", to: OSS, why: "offline" });
  assert.deepEqual(outcome(rules({ backup: OSS, maxOut: "0.25" }), GEMMA, live), { kind: "falls_back", to: OSS, why: "price" });
  assert.deepEqual(outcome(rules({ maxOut: "0.25" }), GEMMA, live), { kind: "falls_back", to: null, why: "price" }, "two could answer: the gateway picks");
  assert.deepEqual(outcome(rules({ maxOut: "0.1" }), GEMMA, live), { kind: "refused", code: "price_above_key_limit" });
  assert.deepEqual(outcome(rules({ allowed: [QWEN4] }), QWEN4, live), { kind: "refused", code: "no_provider_available" });
});

test("a link carries the rules to the keys page, and a tampered one carries nothing odd", () => {
  const r = rules({ daily: "0.5", allowed: [QWEN8], maxOut: "0.3", backup: GEMMA });
  const href = rulesHref(r);
  assert.match(href, /^\/app\/keys#rules=/);
  assert.deepEqual(readDraft(rulesFromHash(href.slice("/app/keys".length))!).rules, r);
  assert.equal(rulesHref(rules({})), "/app/keys");
  assert.equal(rulesFromHash("#rules=%7Bnope"), null);
  assert.equal(rulesFromHash("#other"), null);
  assert.deepEqual(rulesFromHash(`#rules=${encodeURIComponent(JSON.stringify({ daily_cap_micro: 5, allowed_models: ["<b>", QWEN8], max_price: { prompt: "x" }, backup_model: {} }))}`), { ...NO_RULES, allowed: [QWEN8] });
});

test("a community model: nothing stands in for it, and it stands in for nothing", () => {
  const mine = (endpoints: number) => ({ id: "ada/tiny-27b", cusp: { endpoints, community: true, pricing: { prompt: "0.01", completion: "0.02" } } }) as never;
  assert.deepEqual(outcome(rules({}), "ada/tiny-27b", [...live, mine(1)]), { kind: "answers" });
  assert.deepEqual(outcome(rules({ backup: GEMMA }), "ada/tiny-27b", [...live, mine(0)]), { kind: "refused", code: "no_provider_available" });
  assert.deepEqual(outcome(rules({}), QWEN8, [m(QWEN8, 0, null, null), mine(1)]), { kind: "refused", code: "no_provider_available" });
  assert.deepEqual(outcome(rules({ allowed: [QWEN8] }), "ada/tiny-27b", [...live, mine(1)]), { kind: "refused", code: "model_not_allowed" });
});
