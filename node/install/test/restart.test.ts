/** `cusp-node restart` against a fake service manager: nothing here touches launchd or systemd. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { restartMain } from "../src/restart";
import { serviceIsFor, systemdPath, systemdUnit } from "../src/service";

const home = () => mkdtempSync(join(tmpdir(), "cusp-restart-"));
const state = (dir: string, over: Record<string, unknown> = {}) =>
  writeFileSync(join(dir, "state.json"), JSON.stringify({ v: 1, pid: 4242, version: "0.1.4", provider: "Prov", startedAt: 1, link: { phase: "connected", status: "probation", lastClose: null }, ...over }));

test("a systemd service is stopped, waited for while it drains, and started again", async () => {
  const dir = home();
  state(dir);
  process.env.XDG_CONFIG_HOME = home();
  mkdirSync(dirname(systemdPath()), { recursive: true });
  writeFileSync(systemdPath(), systemdUnit({ bin: "/x/cusp-node", home: dir, logDir: dir, env: { CUSP_NODE_HOME: dir } }));
  assert.equal(serviceIsFor(dir, "systemd-user"), true);
  assert.equal(serviceIsFor(`${dir}-other`, "systemd-user"), false);
  const calls: string[] = [];
  let running = true;
  let aliveFor = 3;
  const lines: string[] = [];
  const code = await restartMain(dir, {
    kind: "systemd-user",
    alive: (pid) => pid === 4242 && (running || aliveFor-- > 0),
    out: (s) => lines.push(s),
    inPlace: async () => assert.fail("the service manager owns this node"),
    waitMs: 3000,
    run: async (_cmd, args) => {
      calls.push(args.filter((a) => !a.startsWith("--")).join(" "));
      if (args.includes("is-active")) return running ? "active" : "inactive";
      if (args.includes("show")) return "MainPID=4242\n";
      if (args.includes("stop")) running = false;
      if (args.includes("start")) {
        assert.ok(aliveFor < 0, "started only after the old process had gone");
        state(dir, { pid: 4343, startedAt: Date.now() });
      }
      return "";
    },
  });
  assert.equal(code, 0, lines.join("\n"));
  assert.match(lines.at(-1)!, /the running node \(pid 4343\) restarted, cusp-node 0\.1\.4: connected as provider Prov, gateway status probation/);
  delete process.env.XDG_CONFIG_HOME;
  assert.ok(calls.findIndex((c) => c.startsWith("stop")) < calls.findIndex((c) => c.startsWith("start")));
});

test("a node no service owns restarts itself", async () => {
  const dir = home();
  state(dir);
  let asked = 0;
  const code = await restartMain(dir, { kind: "none", out: () => undefined, alive: () => true, run: async () => null, inPlace: async () => (asked++, 0) });
  assert.deepEqual([code, asked], [0, 1]);
});
