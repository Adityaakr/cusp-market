/**
 * Copy rules for the site and the app (M1 truth pass). Marketing is about using reserved capacity, never about
 * resale gains or beating spot (SUP 1795, product doc D2); nothing claims a mainnet launch or a verified TEE; claim
 * transferability stays unstated while K7 is open. Comments are skipped: they may name the rules they follow.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCAN = ["app", "components", "lib/site.ts", "lib/cusp/gateway.ts", "lib/cusp/trust.ts", "lib/cusp/models.ts"];

function files(path: string): string[] {
  const abs = join(ROOT, path);
  if (statSync(abs).isFile()) return [abs];
  return readdirSync(abs).flatMap((name) => files(join(path, name)));
}

/** Source text with comments removed, as [line number, text] pairs. */
function codeLines(file: string): [number, string][] {
  const out: [number, string][] = [];
  let inBlock = false;
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((raw, i) => {
      let line = raw;
      if (inBlock) {
        const end = line.indexOf("*/");
        if (end < 0) return;
        line = line.slice(end + 2);
        inBlock = false;
      }
      line = line.replace(/\/\*.*?\*\//g, "").replace(/\{\s*\/\*.*?\*\/\s*\}/g, "");
      const start = line.indexOf("/*");
      if (start >= 0) {
        inBlock = true;
        line = line.slice(0, start);
      }
      if (/^\s*\/\//.test(line)) return;
      out.push([i + 1, line]);
    });
  return out;
}

const sources = SCAN.flatMap(files).filter((f) => /\.(tsx?|mts)$/.test(f) && !/\.test\.mts$/.test(f));

type Rule = { name: string; pattern: RegExp; allow?: (file: string, line: string) => boolean };

const rules: Rule[] = [
  { name: "below-spot pitch", pattern: /below (?:<b>)?\$?[\d.]*(?:<\/b>)? ?spot|% below|discount to spot|cheaper than spot/i },
  { name: "resale profit", pattern: /\bprofit|resells? \d+M|resold at a|exit through resale|unused claims (?:trade|resell)|resell what/i, allow: (f) => f.endsWith("components/pages/legal.ts") },
  { name: "mainnet launch claim", pattern: /on solana mainnet|solana mainnet"|live on mainnet|Yes\. CUSP is built for Solana mainnet/i },
  { name: "transferable claim (K7 open)", pattern: /transferable/i, allow: (f) => f.endsWith("testimonials/data.ts") },
  { name: "integration claim for logo-strip companies", pattern: /Works with the providers|partnered with|our partners/i },
  { name: "verified model or TEE", pattern: /model verified|TEE verified|verified TEE|"attested"|>\s*attested\s*</i },
];

for (const rule of rules) {
  test(`copy rule: no ${rule.name}`, () => {
    const hits: string[] = [];
    for (const file of sources) {
      for (const [n, line] of codeLines(file)) {
        if (rule.pattern.test(line) && !rule.allow?.(file, line)) hits.push(`${relative(ROOT, file)}:${n}: ${line.trim().slice(0, 140)}`);
      }
    }
    assert.deepEqual(hits, []);
  });
}

test("the FAQ answers the mainnet question with the truth", async () => {
  const { faqColumns } = await import("../../components/sections/faq/data.ts");
  const live = faqColumns.flat().find((q: { id: string }) => q.id === "live");
  assert.ok(live);
  assert.match(live.answer, /^Not yet\./);
  assert.match(live.answer, /audit/);
});

test("the hero leads with reserved capacity backed by a bond", async () => {
  const src = readFileSync(join(ROOT, "components/sections/Hero.tsx"), "utf8");
  assert.match(src, /titleLines: \["Reserved inference,", "backed by a bond"\]/);
});
