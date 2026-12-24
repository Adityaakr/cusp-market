/**
 * Copy rules for the site and the app (docs/spec.md section 1, "Wording rules"):
 * - never claim that Solana verifies model execution: named verifiers check models off chain;
 * - "verified" never appears without a tier (signed, metered, audited, re-executed, upstream-attested);
 * - nothing claims mainnet or real money;
 * - the marketing site carries no forward-market terms from CUSP v1 (auctions, claims, bonds, resale).
 * The first and third rules scan the whole site and app. The tier and forward-market rules scan the site's own files
 * (lane A2) for now; the app joins them once its v2 screens replace the v1 ones. Comments are skipped: they may name
 * the rules they follow.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCAN = ["app", "components", "lib/site.ts", "lib/cusp"];
/** The marketing site, docs and status pages: everything outside the /app product (lane A2's files). */
const SITE = [
  "app/page.tsx",
  "app/layout.tsx",
  "app/not-found.tsx",
  "app/contact-us",
  "app/privacy-policy",
  "app/terms-of-service",
  "app/docs",
  "app/status",
  "components/sections",
  "components/layout",
  "components/ui",
  "components/pages",
  "components/docs",
  "components/status",
  "lib/site.ts",
  "content/docs",
];

function files(path: string): string[] {
  const abs = join(ROOT, path);
  if (!existsSync(abs)) return [];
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

const isSource = (f: string) => /\.(tsx?|mts|mdx?)$/.test(f) && !/\.test\.mts$/.test(f);
const sources = SCAN.flatMap(files).filter(isSource);
const siteSources = SITE.flatMap(files).filter(isSource);

type Rule = { name: string; pattern: RegExp; scope: string[]; allow?: (file: string, line: string) => boolean };

const TIERS = /\b(?:signed|metered|audited|re-executed|upstream-attested)\b/i;
const legal = (f: string) => f.endsWith("components/pages/legal.ts");

const rules: Rule[] = [
  {
    name: "claim that Solana verifies models",
    pattern: /solana(?: itself)? (?:verif(?:ies|y)|checks?|proves?) (?:the )?(?:model|inference|execution|responses?|outputs?)|verified (?:by|on) solana|onchain model verification/i,
    scope: sources,
  },
  {
    name: "mainnet or real-money claim",
    pattern: /on solana mainnet|solana mainnet"|live on mainnet|now on mainnet|mainnet is live|launched on mainnet|real USDC|real money (?:is|now)/i,
    scope: sources,
    allow: (_f, line) => /not (?:yet )?(?:on )?mainnet|nothing .*mainnet|no mainnet|before mainnet|mainnet waits|not real money|nothing you spend here is real money/i.test(line),
  },
  {
    name: '"verified" without a tier',
    pattern: /(?<![.\w-])verified\b/i,
    scope: siteSources,
    allow: (_f, line) => TIERS.test(line),
  },
  {
    name: "verified model or TEE",
    pattern: /model verified|TEE verified|verified TEE|"attested"|>\s*attested\s*</i,
    scope: sources,
  },
  {
    name: "forward-market term on the site",
    pattern: /forward market|\bresal(?:e|es)\b|\bresell|sealed(?:[- ]bid| auction)|\bauction|clearing price|delivery (?:month|window)|\bbond(?:s|ed)?\b|\bpresell|\bescrow|\bslash(?:ed|ing)?\b|claim token|\bcDSF|below spot|\bprofit/i,
    scope: siteSources,
    allow: (f) => legal(f),
  },
  {
    name: "integration claim for logo-strip companies",
    pattern: /Works with the providers|partnered with|our partners/i,
    scope: siteSources,
  },
];

for (const rule of rules) {
  test(`copy rule: no ${rule.name}`, () => {
    const hits: string[] = [];
    for (const file of rule.scope) {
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

test("the hero leads with the open marketplace", async () => {
  const src = readFileSync(join(ROOT, "components/sections/Hero.tsx"), "utf8");
  assert.match(src, /eyebrow: "open inference marketplace"/);
});

test("the app button carries a Devnet tag on every site page", async () => {
  const { devnetNotice } = await import("../site.ts");
  assert.equal(devnetNotice.label, "Devnet");
  assert.match(devnetNotice.text, /mainnet/);
  const nav = readFileSync(join(ROOT, "components/layout/Navigation.tsx"), "utf8");
  assert.match(nav, /devnetNotice\.label/);
});

test("each tier card states what it does not prove", async () => {
  const { tiers } = await import("../../components/sections/testimonials/data.ts");
  assert.ok(tiers.length >= 3);
  for (const t of tiers) {
    assert.match(t.tier, TIERS);
    assert.ok(t.doesNotProve.length > 10, `${t.tier} has no "does not prove" text`);
  }
});

test("the rules catch what they are for", () => {
  const rule = (name: string) => rules.find((r) => r.name.startsWith(name))!;
  assert.ok(rule("claim that Solana").pattern.test("Solana verifies the model"));
  assert.ok(rule("mainnet").pattern.test("CUSP is live on mainnet"));
  assert.ok(rule('"verified"').pattern.test("A verified provider"));
  assert.ok(!rule('"verified"').pattern.test("className={styles.verified}"));
  assert.ok(rule("forward-market").pattern.test("Win a sealed auction"));
});
