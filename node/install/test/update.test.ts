import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { assetName, autoUpdatePlist, autoUpdateUnits, compareVersions, installedBinary, parseSums, releaseBase, selfUpdate, type UpdateDeps } from "../src/update";

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** A release directory served from memory: VERSION, SHA256SUMS and one binary. */
function release(version: string, bin: Buffer, opts: { badSum?: boolean; missing?: string[] } = {}) {
  const name = assetName();
  const files: Record<string, Buffer | string> = {
    VERSION: `${version} abc1234\n`,
    SHA256SUMS: `${opts.badSum ? "0".repeat(64) : sha(bin)}  ${name}\n${sha(`${version} abc1234\n`)}  VERSION\n`,
    [name]: bin,
  };
  for (const m of opts.missing ?? []) delete files[m];
  const got: string[] = [];
  const fetch = (async (url: string) => {
    got.push(url);
    const f = url.split("/").pop()!;
    if (!(f in files)) return new Response("not found", { status: 404 });
    const body = files[f]!;
    return new Response(typeof body === "string" ? body : new Uint8Array(body));
  }) as UpdateDeps["fetch"];
  return { fetch, got };
}

function setup(current = "0.1.0") {
  const dir = mkdtempSync(join(tmpdir(), "cusp-update-"));
  const binary = join(dir, "cusp-node");
  writeFileSync(binary, "old binary", { mode: 0o755 });
  const lines: string[] = [];
  return { dir, binary, lines, base: { say: (s: string) => lines.push(s), binary, current, restart: async () => "restarted the launchd service on the new version" } };
}

test("versions compare numerically, and a pre-release sorts before its release", () => {
  assert.equal(compareVersions("0.10.0", "0.9.9"), 1);
  assert.equal(compareVersions("v1.2.0", "1.2"), 0);
  assert.equal(compareVersions("1.2.0-rc.1", "1.2.0"), -1);
  assert.equal(compareVersions("0.1.0", "0.2.0"), -1);
});

test("SHA256SUMS parses both sha256sum and shasum binary-mode lines", () => {
  const m = parseSums(`${"a".repeat(64)}  cusp-node-linux-x64\n${"B".repeat(64)} *cusp-node-darwin-arm64\ngarbage\n`);
  assert.equal(m.get("cusp-node-linux-x64"), "a".repeat(64));
  assert.equal(m.get("cusp-node-darwin-arm64"), "b".repeat(64));
  assert.equal(m.size, 2);
});

test("release location: explicit base, then $CUSP_DOWNLOAD_BASE, then a pinned or latest GitHub release", () => {
  assert.equal(releaseBase({ base: "http://x/dl/", env: {} }), "http://x/dl");
  assert.equal(releaseBase({ env: { CUSP_DOWNLOAD_BASE: "http://mirror/" } }), "http://mirror");
  assert.equal(releaseBase({ version: "v0.2.0", env: {} }), "https://github.com/Adityaakr/cusp-market/releases/download/v0.2.0");
  assert.equal(releaseBase({ env: { CUSP_REPO: "https://github.com/o/r" } }), "https://github.com/o/r/releases/latest/download");
  assert.equal(assetName("linux", "x64"), "cusp-node-linux-x64");
  assert.throws(() => assetName("win32", "x64"), /no cusp-node release/);
});

test("only the compiled binary updates itself; a source install is told to rerun the installer", () => {
  assert.equal(installedBinary("/home/u/.cusp/bin/cusp-node"), "/home/u/.cusp/bin/cusp-node");
  assert.equal(installedBinary("/x/cusp-node-linux-x64"), "/x/cusp-node-linux-x64");
  assert.equal(installedBinary("/usr/bin/node"), null);
});

test("a newer release is downloaded, checksum verified, tested, swapped in and the service restarted", async () => {
  const s = setup();
  const r = release("0.2.0", Buffer.from("new binary"));
  const res = await selfUpdate({ base: "http://dl" }, { ...s.base, fetch: r.fetch, probe: () => "0.2.0" });
  assert.equal(res.code, 0, s.lines.join("\n"));
  assert.ok(res.updated);
  assert.equal(readFileSync(s.binary, "utf8"), "new binary");
  assert.equal(readFileSync(`${s.binary}.old`, "utf8"), "old binary");
  assert.ok(!existsSync(`${s.binary}.new`));
  assert.ok(s.lines.some((l) => l.includes("checksum verified")));
  assert.ok(s.lines.some((l) => l.includes("restarted the launchd service")));
});

test("already the latest: nothing is downloaded; --check only reports", async () => {
  const s = setup("0.2.0");
  const r = release("0.2.0", Buffer.from("x"));
  const same = await selfUpdate({ base: "http://dl" }, { ...s.base, fetch: r.fetch });
  assert.equal(same.code, 0);
  assert.ok(!same.updated);
  assert.deepEqual(r.got, ["http://dl/VERSION"]);
  const c = setup("0.1.0");
  const check = await selfUpdate({ base: "http://dl", check: true }, { ...c.base, fetch: r.fetch });
  assert.equal(check.code, 0);
  assert.ok(!check.updated);
  assert.equal(readFileSync(c.binary, "utf8"), "old binary");
});

test("a checksum mismatch or a missing checksum leaves the installed binary alone", async () => {
  const s = setup();
  const bad = await selfUpdate({ base: "http://dl" }, { ...s.base, fetch: release("0.2.0", Buffer.from("tampered"), { badSum: true }).fetch, probe: () => "0.2.0" });
  assert.equal(bad.code, 1);
  assert.match(s.lines.join("\n"), /checksum mismatch/);
  assert.equal(readFileSync(s.binary, "utf8"), "old binary");
  const t = setup();
  const none = await selfUpdate({ base: "http://dl" }, { ...t.base, fetch: release("0.2.0", Buffer.from("x"), { missing: ["SHA256SUMS"] }).fetch });
  assert.equal(none.code, 1);
  assert.equal(readFileSync(t.binary, "utf8"), "old binary");
});

test("a new binary that does not run or reports another version is discarded", async () => {
  const s = setup();
  const res = await selfUpdate({ base: "http://dl" }, { ...s.base, fetch: release("0.2.0", Buffer.from("broken")).fetch, probe: () => null });
  assert.equal(res.code, 1);
  assert.equal(readFileSync(s.binary, "utf8"), "old binary");
  assert.ok(!existsSync(`${s.binary}.new`));
});

test("a source install is not touched", async () => {
  const s = setup();
  const res = await selfUpdate({ base: "http://dl" }, { ...s.base, binary: null, fetch: release("0.2.0", Buffer.from("x")).fetch });
  assert.equal(res.code, 1);
  assert.match(s.lines.join("\n"), /runs from source/);
});

test("daily update jobs run `update --yes` and log next to the node", () => {
  const p = autoUpdatePlist("/Users/a/.cusp/bin/cusp-node", "/Users/a/.cusp/node/logs", 4, 30);
  assert.match(p, /<string>\/Users\/a\/\.cusp\/bin\/cusp-node<\/string>\n {4}<string>update<\/string>\n {4}<string>--yes<\/string>/);
  assert.match(p, /<key>Hour<\/key>\n {4}<integer>4<\/integer>/);
  const u = autoUpdateUnits("/home/u/.cusp/bin/cusp-node", "/home/u/.cusp/node/logs");
  assert.match(u.service, /^ExecStart="\/home\/u\/\.cusp\/bin\/cusp-node" update --yes$/m);
  assert.match(u.timer, /^OnCalendar=daily$/m);
  assert.match(u.timer, /^Persistent=true$/m);
});
