import assert from "node:assert/strict";
import { test } from "node:test";
import { checkView, columns, reportView } from "./admission-view.ts";
import type { AdmissionCheck } from "./api-types.ts";
import { admission } from "./fixtures/index.ts";

const HASH = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
/** A report as the verifier writes it (verifier/src/admission/suite.ts), taken from a live one. */
const LIVE: AdmissionCheck[] = [
  { name: "health", ok: true, detail: "connected" },
  { name: "offer posted", ok: true, detail: "in 50000 out 200000 micro-USDC per 1M" },
  { name: "manifest listed for model", ok: true, detail: HASH },
  { name: "streaming answer and receipt", ok: true, detail: "receipt verifies against the relayed bytes" },
  { name: "non-streaming answer and receipt", ok: true, detail: "receipt verifies against the relayed bytes" },
  { name: "canary band", ok: true, detail: "12/12 inside the reference band (p honest = 1.00e+0)" },
  { name: "token parity", ok: true, detail: "0 of 12 answers billed beyond the pinned-tokenizer recount" },
  { name: "tools: tool cases answered", ok: true, detail: "8/8" },
  { name: "tools: tool call schema accuracy", ok: true, detail: "every call valid" },
  { name: "tools: tools triggered when needed", ok: true, detail: "100%" },
  { name: "tools: no tool calls when not needed", ok: true, detail: "33%" },
  { name: "tools: trigger agreement with reference", ok: true, detail: "100%" },
  { name: "JSON mode", ok: true, detail: "valid JSON object" },
  { name: "throughput at declared capacity", ok: true, detail: "4/4 in flight answered; p90 TTFT 16987 ms, p50 18.1 tok/s" },
];
const detail = (name: string, d: string, ok = true) => checkView({ name, ok, detail: d }).detail;

test("a live report: every check grouped, the headline figures, three even columns", () => {
  const v = reportView({ checks: LIVE });
  assert.equal(`${v.passed}/${v.total}`, "14/14");
  assert.deepEqual(v.figures.map((f) => f.value), ["12/12", "18.1 tok/s", "17.0 s"]);
  assert.deepEqual(v.groups.map((g) => `${g.id}:${g.checks.length}`), ["connection:3", "receipts:2", "honesty:2", "tools:5", "output:2"]);
  const cols = columns(v.groups);
  assert.deepEqual(cols.map((c) => c.reduce((s, g) => s + g.checks.length, 0)).sort(), [4, 5, 5]);
  assert.equal(cols.flat().length, 5);
});

test("details are in plain words", () => {
  assert.equal(detail("offer posted", "in 50000 out 200000 micro-USDC per 1M"), "$0.05 in / $0.20 out per 1M");
  assert.equal(detail("canary band", "12/12 inside the reference band (p honest = 1.00e+0)"), "12 of 12 answers match the reference");
  assert.match(detail("canary band", "3/12 inside the reference band (p honest = 1.00e-5)", false)!, /1 time in 100,000$/);
  assert.equal(detail("token parity", "0 of 12 answers billed beyond the pinned-tokenizer recount"), "None of 12 answers billed above CUSP's recount");
  assert.match(detail("manifest listed for model", HASH, false)!, /does not list/);
  for (const c of LIVE) assert.doesNotMatch(checkView(c).detail!, /micro-USDC|p honest|TTFT|[0-9a-f]{64}/);
});

test("a failed check leaves its group, keeps its fix, and an unknown detail or check is shown as it came", () => {
  const v = reportView({ checks: [...LIVE.slice(0, 6), { name: "token parity", ok: false, detail: "12 of 12 answers billed beyond the pinned-tokenizer recount", fix: "Check the engine." }, { name: "new check", ok: true, detail: "odd" }] });
  assert.deepEqual(v.failed.map((c) => [c.label, c.detail, c.fix]), [["Token count", "12 of 12 answers billed above CUSP's recount", "Check the engine."]]);
  assert.ok(v.groups.every((g) => g.checks.every((c) => c.ok)));
  assert.deepEqual(v.groups.at(-1)!.checks, [{ key: "new check", label: "New check", ok: true, detail: "odd", fix: undefined }]);
});

test("no check of the sample reports is lost", () => {
  for (const r of admission) {
    const v = reportView(r);
    assert.equal(v.failed.length + columns(v.groups).flat().reduce((s, g) => s + g.checks.length, 0), r.checks.length);
    assert.ok(!v.groups.some((g) => g.id === "other"));
  }
  assert.deepEqual(columns([]), []);
});
