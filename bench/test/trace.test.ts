import { strict as assert } from "node:assert";
import { test } from "node:test";

import { HANDBOOK, loadQuality } from "../src/quality";
import { loadTrace, makeTrace, messagesFor, sliceTrace, SPECS, traceHash } from "../src/trace";

const quality = loadQuality();

test("the committed traces are exactly what their specs generate", () => {
  for (const spec of SPECS) assert.deepEqual(loadTrace(spec.name), makeTrace(spec, quality), `${spec.name}: run npm run traces`);
});

test("traces are in time order, inside their duration, and use only their own split", () => {
  for (const spec of SPECS) {
    const t = loadTrace(spec.name);
    for (const [i, r] of t.requests.entries()) {
      assert.ok(r.atMs >= 0 && r.atMs <= t.durationMs);
      assert.ok(i === 0 || r.atMs >= t.requests[i - 1]!.atMs);
      assert.equal(quality.byId.get(r.q)!.split, t.split, `${spec.name} ${r.q}`);
      if (!r.job && r.doc) assert.equal(quality.byId.get(r.q)!.doc, r.doc);
    }
  }
});

test("the burst is a burst, and an agent job arrives all at once on one prefix", () => {
  const b = loadTrace("burst").requests;
  const during = b.filter((r) => r.atMs >= 60_000 && r.atMs < 90_000).length / 30;
  const before = b.filter((r) => r.atMs < 60_000).length / 60;
  assert.ok(during > 4 * before, `${during}/s against ${before}/s`);
  const job = loadTrace("hour").requests.filter((r) => r.job === "job-1");
  assert.equal(job.length, 12);
  assert.equal(new Set(job.map((r) => r.atMs)).size, 1);
  assert.ok(job.every((r) => r.doc === HANDBOOK));
});

test("a slice keeps relative times and has its own hash", () => {
  const t = loadTrace("burst");
  const s = sliceTrace(t, 60, 90);
  assert.equal(s.durationMs, 30_000);
  assert.equal(s.requests[0]!.atMs, t.requests.find((r) => r.atMs >= 60_000)!.atMs - 60_000);
  assert.notEqual(traceHash(s), traceHash(t));
  assert.equal(traceHash(sliceTrace(t, 0, 150)), traceHash(t));
  assert.throws(() => sliceTrace(t, 10, 10));
});

test("the salt comes first and the document before the question", () => {
  const r = loadTrace("smoke").requests.find((x) => x.doc)!;
  const [a, b] = [messagesFor(quality, r, "AAAA"), messagesFor(quality, r, "BBBB", "/no_think")];
  assert.ok(a[0]!.content.startsWith("Session AAAA."));
  assert.equal(a[0]!.content.replace("AAAA", "BBBB"), b[0]!.content);
  assert.ok(a[0]!.content.includes(quality.docs.get(r.doc!)!));
  assert.ok(b[1]!.content.endsWith(" /no_think"));
});
