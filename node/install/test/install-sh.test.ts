/**
 * Runs install.sh for real against a local download server: binary method, checksum check, PATH edit, and the
 * hand-off to `cusp-node quickstart` with the installer's arguments.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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

/** A PATH with the system's tools but no openssl, and perl only when asked for. */
function pathWithout(perl: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "cusp-path-"));
  for (const t of ["sh", "uname", "grep", "sysctl", "curl", "shasum", "sha256sum", "cut", "head", "dirname", "basename", "mktemp", "mkdir", "mv", "rm", "chmod", "tar", "cat", ...(perl ? ["perl"] : [])]) {
    const found = spawnSync("sh", ["-c", `command -v ${t}`], { encoding: "utf8" }).stdout.trim();
    if (found.startsWith("/")) symlinkSync(found, join(dir, t));
  }
  if (!existsSync(join(dir, "sha256sum"))) {
    // shasum is a perl script; without perl on PATH, stand in for it with this Node.
    rmSync(join(dir, "shasum"), { force: true });
    writeFileSync(join(dir, "sha256sum"), `#!${process.execPath}\nconst f = process.argv[2]; console.log(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(f)).digest("hex") + "  " + f);\n`, { mode: 0o755 });
  }
  return dir;
}

test("without a capable openssl, perl checks the signature: good installs, forged is refused", async () => {
  const PATH = pathWithout(true);
  const good = await install({ CUSP_NO_QUICKSTART: "1", PATH });
  assert.equal(good.status, 0, good.stderr + good.stdout);
  assert.match(good.stdout, /checksum and signature verified/);
  sigMode = "forged";
  try {
    const forged = await install({ CUSP_NO_QUICKSTART: "1", PATH, CUSP_ALLOW_UNVERIFIED: "1" });
    assert.notEqual(forged.status, 0);
    assert.match(forged.stderr, /signature does not match/);
    assert.ok(!existsSync(join(forged.home, ".cusp", "bin", "cusp-node")));
  } finally {
    sigMode = "good";
  }
});

test("with nothing to check the signature with, it stops unless told to go on", async () => {
  const PATH = pathWithout(false);
  const r = await install({ CUSP_NO_QUICKSTART: "1", PATH });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /cannot check the release signature/);
  assert.ok(!existsSync(join(r.home, ".cusp", "bin", "cusp-node")));
  const anyway = await install({ CUSP_NO_QUICKSTART: "1", PATH, CUSP_ALLOW_UNVERIFIED: "1" });
  assert.equal(anyway.status, 0, anyway.stderr);
  assert.match(anyway.stderr, /NOT checked/);
});

test("auto never falls back to unsigned source, and plain http is refused", async () => {
  const gone = await install({ CUSP_NO_QUICKSTART: "1", CUSP_INSTALL_METHOD: "auto", CUSP_DOWNLOAD_BASE: base.replace("/v1", "/missing") });
  assert.notEqual(gone.status, 0);
  assert.match(gone.stderr, /CUSP_INSTALL_METHOD=source/);
  const http = await install({ CUSP_NO_QUICKSTART: "1", CUSP_DOWNLOAD_BASE: "http://mirror.example/v1" });
  assert.notEqual(http.status, 0);
  assert.match(http.stderr, /must be an https/);
});

test("the perl check agrees with node on valid and altered signatures", () => {
  const src = readFileSync(INSTALL, "utf8");
  const perl = /PERL_ED25519='([^']*)'/.exec(src)![1]!;
  const dir = mkdtempSync(join(tmpdir(), "cusp-perl-"));
  const file = (n: string, b: Buffer | string) => (writeFileSync(join(dir, n), b), join(dir, n));
  const run = (pem: string, sig: Buffer, msg: Buffer) => spawnSync("perl", ["-e", perl, file("k", pem), file("s", sig.toString("base64")), file("m", msg)], { encoding: "utf8" });
  for (let i = 0; i < 6; i++) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const msg = Buffer.from("x".repeat(i * 97));
    const sig = sign(null, msg, privateKey);
    const ok = run(pem, sig, msg);
    assert.equal(ok.status, 0, ok.stderr);
    const bad = Buffer.from(sig);
    bad[i * 12]! ^= 1;
    assert.equal(run(pem, bad, msg).status, 1);
    assert.equal(run(pem, sig, Buffer.concat([msg, Buffer.from("!")])).status, 1);
  }
  // S + L is the same scalar written differently: a second valid-looking signature that must not pass.
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const sig = sign(null, Buffer.from("m"), privateKey);
  const L = (1n << 252n) + 27742317777372353535851937790883648493n;
  let s = BigInt("0x" + Buffer.from(sig.subarray(32)).reverse().toString("hex")) + L;
  for (let i = 32; i < 64; i++, s >>= 8n) sig[i] = Number(s & 255n);
  assert.equal(run(publicKey.export({ type: "spki", format: "pem" }).toString(), sig, Buffer.from("m")).status, 1);
});

test("Termux on Android is recognised: no binary for it, and source needs Termux's own Node.js", async () => {
  const termux = { TERMUX_VERSION: "0.118.1", PREFIX: "/data/data/com.termux/files/usr" };
  const auto = await install({ ...termux, CUSP_INSTALL_METHOD: "auto", CUSP_NO_QUICKSTART: "1" });
  assert.notEqual(auto.status, 0);
  assert.match(auto.stdout, /platform: android-(arm64|x64) \(Termux\)/);
  assert.match(auto.stdout, /only while charging, on Wi-Fi and cool/);
  assert.match(auto.stderr, /no signed Android build yet.*pkg install nodejs-lts git.*CUSP_INSTALL_METHOD=source/);
  assert.equal(existsSync(join(auto.home, ".cusp", "bin", "cusp-node")), false, "nothing downloaded");

  const source = await install({ ...termux, CUSP_INSTALL_METHOD: "source", CUSP_NO_QUICKSTART: "1", PATH: "/usr/bin:/bin" });
  assert.notEqual(source.status, 0);
  assert.match(source.stderr, /Termux needs its own Node\.js \d+ or newer: run pkg install nodejs-lts/, "never the glibc build from nodejs.org");
  assert.equal(existsSync(join(source.home, ".cusp", "runtime", "node")), false);
});
