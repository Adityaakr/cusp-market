import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { axisTop, kindWords, walletTypeOf } from "./stats.ts";

test("every instruction of the program has words of its own", () => {
  const idl = JSON.parse(readFileSync(new URL("../../sdk/src/program/idl/cusp.json", import.meta.url), "utf8")) as { instructions: { name: string }[] };
  for (const { name } of idl.instructions) assert.notEqual(kindWords(name).toLowerCase(), name.replace(/_/g, " "), name);
  assert.equal(kindWords("set_new_thing"), "Set new thing");
});

test("an axis ends on a round number at or above the highest day, with a whole middle", () => {
  for (const n of [0, 1, 2, 3, 7, 9, 11, 99, 101, 640, 1_001, 81_234]) {
    const t = axisTop(n);
    assert.ok(t >= n && Number.isInteger(t / 2), `${n} -> ${t}`);
    assert.ok(t <= Math.max(2, n * 2.5), `${n} -> ${t}`);
  }
});

test("wallet apps are counted by their adapter's name", () => {
  assert.equal(walletTypeOf("Phantom"), "phantom");
  assert.equal(walletTypeOf("CUSP passkey wallet"), "passkey");
  assert.equal(walletTypeOf("Privy"), "email");
  assert.equal(walletTypeOf("Something new"), "other");
  assert.equal(walletTypeOf(null), "other");
});
