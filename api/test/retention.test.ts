/**
 * The request log, its receipts and the all-time counters are never deleted: no code path or migration may remove
 * rows from these tables or drop them, so the all-time figures only ever grow (migration 0016).
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const KEPT = ["requests", "network_totals", "anchors", "settlements"];
const root = new URL("..", import.meta.url).pathname;

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(name) ? [p] : [];
  });
}

test("no cleanup job or migration deletes, drops or empties the request log, receipts or counters", () => {
  const sources = [...files(join(root, "src"), /\.ts$/), ...files(join(root, "migrations"), /\.sql$/), ...files(join(root, "scripts"), /\.(ts|sh|sql)$/)];
  assert.ok(sources.length > 20, "the scan found the gateway's sources");
  const offenders: string[] = [];
  for (const file of sources) {
    // Statements can span lines: read the file as one string with whitespace collapsed.
    const text = readFileSync(file, "utf8").replace(/\s+/g, " ");
    for (const table of KEPT) {
      const t = `["\`]?${table}["\`]?\\b`;
      const verbs = [`delete\\s+from\\s+${t}`, `drop\\s+table\\s+(if\\s+exists\\s+)?${t}`, `truncate\\s+(table\\s+)?${t}`, `insert\\s+or\\s+replace\\s+into\\s+${t}\\s*\\(\\s*id\\s*,\\s*requests`];
      for (const v of verbs) if (new RegExp(v, "i").test(text)) offenders.push(`${file.replace(root, "")}: ${v.split("\\s")[0]} ${table}`);
    }
    // Clearing a stored receipt from a logged request would lose it as surely as deleting the row.
    if (/update\s+requests\s+set\s+[^;]*\breceipt\s*=\s*null/i.test(text)) offenders.push(`${file.replace(root, "")}: clears requests.receipt`);
  }
  assert.deepEqual(offenders, []);
});
