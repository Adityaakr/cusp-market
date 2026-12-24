/**
 * Runs install.sh for real against a local download server: binary method, checksum check, PATH edit, and the
 * hand-off to `cusp-node quickstart` with the installer's arguments.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const INSTALL = join(dirname(fileURLToPath(import.meta.url)), "..", "install.sh");
const os = process.platform === "darwin" ? "darwin" : "linux";
const arch = process.arch === "arm64" ? "arm64" : "x64";
const NAME = `cusp-node-${os}-${arch}`;

/** A stand-in binary: prints a version, and records the quickstart arguments it was handed. */
const FAKE = `#!/bin/sh
case "$1" in
  version) echo "0.0.0-test" ;;
  quickstart) shift; printf '%s\\n' "$@" > "$HOME/quickstart-args" ;;
esac
`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

let server: Server;
let base = "";
let sums = `${sha(FAKE)}  ${NAME}\n`;
/** A stand-in release key; installs in these tests trust it through CUSP_RELEASE_PUBKEY. */
const release = generateKeyPairSync("ed25519");
const RELEASE_PEM = release.publicKey.export({ type: "spki", format: "pem" }).toString().trim();
/** "good": sign the served SHA256SUMS with the release key; "forged": with another key; "none": no .sig file. */
let sigMode: "good" | "forged" | "none" = "good";
const forger = generateKeyPairSync("ed25519").privateKey;

before(async () => {
  server = createServer((req, res) => {
    if (req.url === `/v1/SHA256SUMS`) return res.end(sums);
    if (req.url === `/v1/SHA256SUMS.sig` && sigMode !== "none") return res.end(sign(null, Buffer.from(sums), sigMode === "good" ? release.privateKey : forger).toString("base64"));
    if (req.url === `/v1/${NAME}`) return res.end(FAKE);
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}/v1`;
});
after(() => server.close());

/** Async on purpose: a synchronous spawn would block this process's download server. */
function install(env: Record<string, string>, args: string[] = []): Promise<{ status: number | null; stdout: string; stderr: string; home: string }> {
  const home = mkdtempSync(join(tmpdir(), "cusp-install-"));
  return new Promise((resolve) => {
    // detached: a new session with no controlling terminal, as under CI, so /dev/tty cannot open.
    const c = spawn("sh", [INSTALL, ...args], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, SHELL: "/bin/bash", CUSP_DOWNLOAD_BASE: base, CUSP_INSTALL_METHOD: "binary", CUSP_RELEASE_PUBKEY: RELEASE_PEM, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let stdout = "";
    let stderr = "";
    const t = setTimeout(() => c.kill("SIGKILL"), 30_000);
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("exit", (status) => {
      clearTimeout(t);
      resolve({ status, stdout, stderr, home });
    });
  });
}

test("binary method installs, verifies the checksum and edits PATH once", async () => {
  const r = await install({ CUSP_NO_QUICKSTART: "1" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const bin = join(r.home, ".cusp", "bin", "cusp-node");
  assert.equal(readFileSync(bin, "utf8"), FAKE);
  assert.equal(statSync(bin).mode & 0o111, 0o111);
  assert.match(r.stdout, /checksum( and signature)? verified/);
  const rc = readFileSync(join(r.home, ".bashrc"), "utf8");
  assert.equal(rc.match(/# cusp-node$/gm)?.length, 1);
  assert.match(rc, /\.cusp\/bin:\$PATH/);
});

test("arguments after the script go to quickstart; with no terminal it adds --yes", async () => {
  const r = await install({}, ["--gateway", "ws://127.0.0.1:18787", "--no-service"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const args = readFileSync(join(r.home, "quickstart-args"), "utf8").trim().split("\n");
  assert.deepEqual(args, ["--yes", "--gateway", "ws://127.0.0.1:18787", "--no-service"]);
});

test("a checksum mismatch aborts and installs nothing", async () => {
  const good = sums;
  sums = `${"0".repeat(64)}  ${NAME}\n`;
  try {
    const r = await install({ CUSP_NO_QUICKSTART: "1" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /checksum mismatch/);
    assert.ok(!existsSync(join(r.home, ".cusp", "bin", "cusp-node")));
  } finally {
    sums = good;
  }
});

test("binary method with no release fails with a clear message", async () => {
  const r = await install({ CUSP_NO_QUICKSTART: "1", CUSP_DOWNLOAD_BASE: base.replace("/v1", "/missing") });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no .* binary at/);
});

test("CUSP_NO_MODIFY_PATH leaves shell files alone", async () => {
  const r = await install({ CUSP_NO_QUICKSTART: "1", CUSP_NO_MODIFY_PATH: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(join(r.home, ".bashrc")));
  assert.match(r.stderr, /add .* to your PATH/);
});

/** install.sh checks signatures with openssl; skip the openssl-dependent checks where it lacks Ed25519. */
const opensslEd25519 = spawnSync("sh", ["-c", "openssl genpkey -algorithm ed25519 >/dev/null 2>&1"]).status === 0;

test("a release signed by the release key installs, and says the signature was verified", { skip: !opensslEd25519 && "no openssl with Ed25519" }, async () => {
  const r = await install({ CUSP_NO_QUICKSTART: "1", CUSP_REQUIRE_SIGNATURE: "1" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /checksum and signature verified/);
});

test("a forged or missing signature aborts and installs nothing", { skip: !opensslEd25519 && "no openssl with Ed25519" }, async () => {
  sigMode = "forged";
  try {
    const forged = await install({ CUSP_NO_QUICKSTART: "1" });
    assert.notEqual(forged.status, 0);
    assert.match(forged.stderr, /signature does not match/);
    assert.ok(!existsSync(join(forged.home, ".cusp", "bin", "cusp-node")));
    sigMode = "none";
    const missing = await install({ CUSP_NO_QUICKSTART: "1" });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /unsigned release/);
  } finally {
    sigMode = "good";
  }
});

test("the built-in release key is used when none is given: a release signed by another key is refused", { skip: !opensslEd25519 && "no openssl with Ed25519" }, async () => {
  const r = await install({ CUSP_NO_QUICKSTART: "1", CUSP_RELEASE_PUBKEY: "" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /signature does not match/);
});
