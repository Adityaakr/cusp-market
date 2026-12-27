import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { MAKER_LOGOS, MAKER_ORGS, makerOf } from "./makers.ts";
import { CATALOG as INSTALLER } from "../../node/install/src/models.ts";
import { CATALOG as GATEWAY } from "../../api/src/catalog/models.ts";

const root = new URL("../../", import.meta.url).pathname;

test("every catalogue model has a named maker: an official logo or, where there is none, a monogram", () => {
  for (const id of new Set([...INSTALLER.map((m) => m.id), ...GATEWAY.map((m) => m.id)])) {
    const m = makerOf(id);
    assert.ok(MAKER_ORGS.has(id.split("/")[0]!), `${id}: its organisation is in the maker map`);
    assert.ok(m.logo || /^[A-Z0-9]{1,2}$/.test(m.initials), `${id}: logo or monogram`);
  }
  assert.equal(makerOf("qwen/qwen3-8b").logo, "/logos/makers/qwen.svg");
  assert.equal(makerOf("qwen/qwen3-8b").name, "Qwen (Alibaba)");
  assert.deepEqual(makerOf("thinkingmachines/inkling-small"), { name: "Thinking Machines", logo: null, initials: "TM" });
  // A community model under a provider's handle: a monogram of the handle.
  assert.deepEqual(makerOf("alice-lab/my-model"), { name: "alice-lab", logo: null, initials: "AL" });
});

test("every logo is a self-hosted SVG with no script, event handler or outside reference, at 24 px", () => {
  assert.ok(MAKER_LOGOS.length >= 15);
  for (const path of MAKER_LOGOS) {
    const file = `${root}public${path}`;
    assert.ok(existsSync(file), `${path} exists`);
    const svg = readFileSync(file, "utf8");
    assert.match(svg, /^<svg[^>]* height="24"[^>]* viewBox="0 0 24 24" width="24"/, path);
    assert.doesNotMatch(svg, /<script|javascript:|\son\w+=|href="(?!#)/i, path);
    assert.doesNotMatch(svg, /currentColor/, `${path}: a fixed colour, since an <img> has no currentColor`);
  }
  const sources = readFileSync(`${root}public/logos/SOURCES.md`, "utf8");
  for (const path of MAKER_LOGOS) assert.ok(sources.includes(path.split("/").pop()!), `${path} is listed in SOURCES.md`);
});
