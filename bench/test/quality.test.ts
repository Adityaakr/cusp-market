import { strict as assert } from "node:assert";
import { test } from "node:test";

import { grade, loadQuality, numbersIn } from "../src/quality";

const quality = loadQuality();

test("every question: its reference answer passes its grader and its wrong answer fails", () => {
  for (const q of quality.set.questions) {
    assert.equal(grade(q.grader, q.answer), true, `${q.id}: ${q.answer}`);
    assert.equal(grade(q.grader, q.wrong), false, `${q.id}: ${q.wrong}`);
  }
});

test("the set has unique ids, known documents, exceptions and a held-out part", () => {
  const qs = quality.set.questions;
  assert.equal(new Set(qs.map((q) => q.id)).size, qs.length);
  assert.equal(new Set(qs.map((q) => q.question)).size, qs.length);
  for (const q of qs) assert.ok(q.doc === null || quality.docs.has(q.doc), q.id);
  assert.ok(qs.filter((q) => q.exception).length >= 15);
  assert.ok(qs.filter((q) => q.split === "holdout").length >= 10);
});

test("an answer that keeps the deadline but drops the condition is wrong", () => {
  const g = quality.byId.get("returns-jacket")!.grader;
  assert.equal(grade(g, "Yes, within 30 days if it's unworn."), true);
  assert.equal(grade(g, "Yes, within 30 days."), false);
  assert.equal(grade(g, "Yes, if it is unworn."), false);
});

test("graders accept ordinary formatting and refuse hedging", () => {
  assert.equal(grade({ type: "number", value: 12.65 }, "You get **12.65** euros."), true);
  assert.equal(grade({ type: "number", value: 1000 }, "1,000"), true);
  assert.equal(grade({ type: "number", value: 5 }, "Between 5 and 20"), false);
  assert.equal(grade({ type: "choice", value: "no", options: ["yes", "no"] }, "No."), true);
  assert.equal(grade({ type: "choice", value: "no", options: ["yes", "no"] }, "Yes and no"), false);
  assert.equal(grade({ type: "choice", value: "no", options: ["yes", "no"] }, "I do not know"), false);
  assert.equal(grade({ type: "json", equals: { a: 1 } }, "```json\n{\"a\": 1}\n```"), true);
  assert.equal(grade({ type: "json", equals: { a: 1 } }, "{\"a\": \"1\"}"), false);
  assert.equal(grade({ type: "sequence", items: ["a", "b"] }, "b, a"), false);
  for (const empty of ["", "  ", null, undefined]) assert.equal(grade({ type: "facts", all: [] }, empty), false);
});

test("numbersIn reads decimals, thousands and negatives, and not version strings", () => {
  assert.deepEqual(numbersIn("4.95 and 1,250,000 and -3, v2"), [4.95, 1250000, -3]);
});
