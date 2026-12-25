/** `--help` on every subcommand: it prints that command's page and runs nothing. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { helpFor, helpOverview, wantsHelp } from "../src/help";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const D = { api: "https://api.example", statusPort: 7470 };
/** The commands `dispatch` knows, read from the source so a new one without a page fails here. */
const COMMANDS = [...readFileSync(join(ROOT, "src", "cli.ts"), "utf8").split("async function dispatch")[1]!.matchAll(/case "([a-z]+)":/g)].map((m) => m[1]!);

test("every subcommand has a help page, and the overview names it", () => {
  assert.ok(COMMANDS.length >= 14, COMMANDS.join());
  for (const c of COMMANDS) {
    assert.match(helpFor(c, D) ?? "", new RegExp(`^cusp-node ${c === "admission" ? "checks" : c}: .+\\n\\nUsage: cusp-node`), c);
    if (c !== "admission") assert.match(helpOverview(D), new RegExp(`^  ${c} `, "m"), c);
  }
  for (const text of [helpOverview(D), ...COMMANDS.map((c) => helpFor(c, D) ?? "")]) assert.doesNotMatch(text, /devnet|testnet|test USDC/i);
  assert.equal(helpFor("nope", D), null);
  assert.equal(helpFor("constructor", D), null);
  assert.deepEqual([["register", "--help"], ["settle", "-h"], ["register", "--price-in", "--help"], ["start"], ["x", "--", "--help"]].map(wantsHelp), [true, true, true, false, false]);
});

test("asking for help runs nothing, with no node set up", () => {
  const home = join(mkdtempSync(join(tmpdir(), "cusp-help-")), "node");
  const cli = (...a: string[]) => spawnSync(join(ROOT, "node_modules", ".bin", "tsx"), [join(ROOT, "src", "cli.ts"), ...a], { encoding: "utf8", env: { ...process.env, CUSP_NODE_HOME: home } });
  for (const args of [["register", "--help"], ["init", "-h"], ["withdraw", "--to", "x", "--help"], ["help", "register"]]) {
    const r = cli(...args);
    assert.deepEqual([r.status, r.stderr], [0, ""], args.join(" "));
    assert.match(r.stdout, new RegExp(`^cusp-node ${args[0] === "help" ? args[1] : args[0]}: `));
  }
  assert.equal(existsSync(home), false);
  const bad = cli("nope", "--help");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unknown command nope/);
});
