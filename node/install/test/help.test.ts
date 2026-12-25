import assert from "node:assert/strict";
import { test } from "node:test";

import { INSTALL_COMMANDS, installHelp, runInstallCommand } from "../src/commands";

test("every setup command answers --help with its page and does nothing else", async (t) => {
  const out: string[] = [];
  t.mock.method(process.stdout, "write", (s: string) => (out.push(String(s)), true));
  for (const c of INSTALL_COMMANDS) {
    assert.match(await installHelp(c), new RegExp(`^cusp-node ${c}\\b`), c);
    assert.doesNotMatch(await installHelp(c), /devnet|testnet|test USDC/i, c);
    // `uninstall` first: with the flag it must not be reached.
    out.length = 0;
    assert.equal(await runInstallCommand(c, c === "service" ? ["uninstall", "--help"] : ["--help"]), 0, c);
    assert.ok(out.join("").includes(await installHelp(c)), c);
  }
});
