#!/usr/bin/env node
// npm audit over every package of the repository, at once. Fails on any high or critical advisory that is not listed
// below with a reason. `node scripts/audit.mjs`; run weekly and on lockfile changes by .github/workflows/audit.yml.
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Accepted advisories (docs/security/review-2026-12.md). Remove an entry when a fixed version exists. */
const ACCEPTED = {
  "GHSA-3gc7-fjrx-p6mg": "bigint-buffer, no fixed release: only @solana/buffer-layout-utils calls it, always with a Buffer of fixed length",
};
/** Extra accepted advisories for one package. */
const ACCEPTED_IN = {
  agents: { "GHSA-mrhx-c7xc-m3w5": "zod 3, which solana-agent-kit's types need: it validates calls from the user's own local agent" },
};
// agents: solana-agent-kit is a development and optional peer dependency, so its tree never ships with CUSP.
const PACKAGES = { ".": [], sdk: [], api: [], node: [], "node/desktop": [], gateway: [], verifier: [], agents: ["--omit=dev", "--omit=peer"], bench: [] };

const audit = (dir, args) =>
  new Promise((resolve, reject) =>
    execFile("npm", ["audit", "--json", "--package-lock-only", ...args], { cwd: join(root, dir), maxBuffer: 64 << 20 }, (_e, out) => {
      try {
        const r = JSON.parse(out);
        if (!r.vulnerabilities) throw new Error(r.error?.summary || r.message || "no result");
        resolve(r.vulnerabilities);
      } catch (e) {
        reject(new Error(`${dir}: npm audit failed: ${e.message}`));
      }
    }),
  );

let bad = 0;
await Promise.all(
  Object.entries(PACKAGES).map(async ([dir, args]) => {
    const seen = new Map();
    for (const v of Object.values(await audit(dir, args))) for (const a of v.via) if (typeof a === "object") seen.set(a.url.split("/").pop(), a);
    const lines = [];
    for (const [id, a] of seen) {
      const why = ACCEPTED[id] ?? ACCEPTED_IN[dir]?.[id];
      const blocks = !why && ["high", "critical"].includes(a.severity);
      if (blocks) bad++;
      lines.push(`  ${blocks ? "FAIL" : why ? "accepted" : "note"} ${a.severity} ${a.name}: ${a.title} ${a.url}${why ? `\n    ${why}` : ""}`);
    }
    console.log([`${dir}: ${seen.size} advisories`, ...lines].join("\n"));
  }),
);
if (bad) console.error(`\n${bad} advisories need a fix or a reason`);
process.exitCode = bad ? 1 : 0;
