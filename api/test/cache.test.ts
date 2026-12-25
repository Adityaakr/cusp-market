/** The isolate's cache (src/cache.ts): how old an answer can be, and that a change is never undone by an older read. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { RefreshingCache } from "../src/cache";

function setup() {
  const s = { t: 0, reads: 0, later: [] as Promise<unknown>[] };
  const cache = new RefreshingCache<number>({ ttlMs: 100, refreshMs: 50, max: 2 }, () => s.t);
  const get = (k = "k") => cache.get(k, async () => ++s.reads, (p) => s.later.push(p));
  return { s, cache, get };
}

test("cache: a young entry is used as it is, one past its end is read again", async () => {
  const { s, get } = setup();
  assert.equal(await get(), 1);
  s.t = 49;
  assert.equal(await get(), 1);
  assert.equal(s.later.length, 0);
  s.t = 100;
  assert.equal(await get(), 2, "at its end nobody gets the old value");
});

test("cache: from half its life a request gets the entry at once and one refresh runs behind it", async () => {
  const { s, get } = setup();
  await get();
  s.t = 60;
  assert.deepEqual(await Promise.all([get(), get(), get()]), [1, 1, 1]);
  assert.equal(s.later.length, 1, "requests at the same time start one refresh, not three");
  await Promise.all(s.later);
  s.t = 105;
  assert.equal(await get(), 2, "the refreshed entry counts its age from its own read");
});

test("cache: an entry's age counts from when its read began, not from when it ended", async () => {
  const s = { t: 0 };
  const cache = new RefreshingCache<string>({ ttlMs: 100, refreshMs: 50 }, () => s.t);
  await cache.get("k", async () => ((s.t = 90), "old"));
  s.t = 100;
  assert.equal(await cache.get("k", async () => "new"), "new");
});

test("cache: a read under way when the cache is cleared is not kept, so a revoked key does not come back", async () => {
  const { s, cache, get } = setup();
  await get();
  s.t = 60;
  let finish!: (v: number) => void;
  const later: Promise<unknown>[] = [];
  await cache.get("k", () => new Promise<number>((r) => (finish = r)), (p) => later.push(p));
  cache.clear();
  finish(99);
  await Promise.all(later);
  assert.equal(await get(), 2, "read again, not 99");
});

test("cache: a refresh that fails leaves the entry to its end, and then the error shows", async () => {
  const { s, cache } = setup();
  const later: Promise<unknown>[] = [];
  const failing = () => Promise.reject(new Error("database down"));
  await cache.get("k", async () => 1);
  s.t = 60;
  assert.equal(await cache.get("k", failing, (p) => later.push(p)), 1);
  await Promise.all(later);
  s.t = 100;
  await assert.rejects(cache.get("k", failing), /database down/);
});

test("cache: holds at most `max` entries, dropping the oldest", async () => {
  const { s, get } = setup();
  await get("a");
  await get("b");
  await get("c");
  assert.equal(s.reads, 3);
  await get("c");
  assert.equal(s.reads, 3);
  await get("a");
  assert.equal(s.reads, 4);
});
