import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { MAKER_LOGOS, MAKER_ORGS, makerOf } from "./makers.ts";
import { CATALOG as INSTALLER } from "../../node/install/src/models.ts";
import { CATALOG as GATEWAY } from "../../api/src/catalog/models.ts";
import { makerName } from "../../node/install/src/makers.ts";

const root = new URL("../../", import.meta.url).pathname;

test("every catalogue model has its maker's logo, never a monogram", () => {
  for (const id of new Set([...INSTALLER.map((m) => m.id), ...GATEWAY.map((m) => m.id)])) {
    const m = makerOf(id);
    assert.ok(MAKER_ORGS.has(id.split("/")[0]!), `${id}: its organisation is in the maker map`);
    assert.ok(m.logo, `${id}: the maker's logo`);
  }
  assert.equal(makerOf("qwen/qwen3-8b").logo, "/logos/makers/qwen.svg");
  assert.equal(makerOf("qwen/qwen3-8b").name, "Qwen (Alibaba)");
  assert.equal(makerOf("thinkingmachines/inkling-small").logo, "/logos/makers/thinkingmachines.png");
  assert.equal(makerOf("prism-ml/bonsai-8b").logo, "/logos/makers/prism-ml.png");
  // A community model under a provider's handle: a monogram of the handle.
  assert.deepEqual(makerOf("alice-lab/my-model"), { name: "alice-lab", logo: null, initials: "AL" });
});

test("the node names every catalogue model's maker as the site does (it keeps its own copy for its image build)", () => {
  for (const id of new Set([...INSTALLER.map((m) => m.id), ...GATEWAY.map((m) => m.id)])) assert.equal(makerName(id), makerOf(id).name, id);
});

test("every logo is self-hosted: an SVG with no script, event handler or outside reference at 24 px, or a 64 px PNG", () => {
  assert.ok(MAKER_LOGOS.length >= 22);
  for (const path of MAKER_LOGOS.filter((p) => p.endsWith(".png"))) {
    const png = readFileSync(`${root}public${path}`);
    assert.equal(png.subarray(1, 4).toString(), "PNG", path);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [64, 64], `${path}: 64 x 64`);
  }
  for (const path of MAKER_LOGOS.filter((p) => p.endsWith(".svg"))) {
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
