/** Which copy of the database a read uses (src/db.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";

import { nearest, nearestThenPrimary, type Reads } from "../src/db";

/** A database whose replica holds `replica` and whose primary holds `primary`; `asked` lists which was read. */
function replicated(replica: string | null, primary: string | null) {
  const asked: string[] = [];
  const copy = (name: string, v: string | null) => ({ prepare: () => ({ first: async () => (asked.push(name), v) }) });
  const db = { ...copy("primary", primary), withSession: (c: string) => (c === "first-primary" ? copy("primary", primary) : copy("replica", replica)) } as unknown as D1Database;
  return { db, asked };
}
const read = (from: Reads) => from.prepare("SELECT 1").first<string>();

test("a row the nearest copy has is read once, there", async () => {
  const { db, asked } = replicated("key", "key");
  assert.equal(await nearestThenPrimary(db, read), "key");
  assert.deepEqual(asked, ["replica"]);
});

test("a key made a moment ago is found on the primary, not refused by a copy that is behind", async () => {
  const { db, asked } = replicated(null, "new key");
  assert.equal(await nearestThenPrimary(db, read), "new key");
  assert.deepEqual(asked, ["replica", "primary"]);
  assert.equal(await nearestThenPrimary(replicated(null, null).db, read), null, "one on neither does not exist");
});

test("a database without sessions is read as it is, once", async () => {
  let n = 0;
  const db = { prepare: () => ({ first: async () => (n++, null) }) } as unknown as D1Database;
  assert.equal(nearest(db), db);
  assert.equal(await nearestThenPrimary(db, read), null);
  assert.equal(n, 1);
});
