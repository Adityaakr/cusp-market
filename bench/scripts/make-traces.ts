/**
 * Writes the committed traces in data/traces from their specs (src/trace.ts).
 *
 *   npm run traces             # write
 *   npm run traces -- --check  # fail if a committed trace differs
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DATA_DIR, loadQuality } from "../src/quality";
import { makeTrace, SPECS, type Trace } from "../src/trace";

export const render = (t: Trace): string => `${JSON.stringify({ ...t, requests: [] }).replace(/\[\]\}$/, "[\n")}${t.requests.map((r) => JSON.stringify(r)).join(",\n")}\n]}\n`;

const quality = loadQuality();
const check = process.argv.includes("--check");
let stale = 0;
for (const spec of SPECS) {
  const path = join(DATA_DIR, "traces", `${spec.name}.json`);
  const text = render(makeTrace(spec, quality));
  if (check) {
    if (!existsSync(path) || readFileSync(path, "utf8") !== text) {
      stale++;
      console.error(`${path} is stale: run npm run traces`);
    }
  } else {
    writeFileSync(path, text);
    console.log(`${spec.name}: ${(JSON.parse(text) as Trace).requests.length} requests`);
  }
}
process.exit(stale ? 1 : 0);
