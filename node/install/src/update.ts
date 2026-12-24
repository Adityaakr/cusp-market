/**
 * `cusp-node update`: replace the installed single-file binary with the latest release, safely.
 *
 *   1. read `<base>/VERSION` ("<version> <commit>") and stop if it is not newer (unless --force or --version);
 *   2. download `SHA256SUMS`, check its Ed25519 signature (`SHA256SUMS.sig`) against the release key, check that the
 *      `VERSION` just read is the signed one (so an old release cannot be passed off as new), download
 *      `cusp-node-<os>-<arch>` and refuse it unless its SHA-256 matches;
 *   3. write it next to the current binary, run `<new> version` and check it reports the expected version;
 *   4. swap it in with a rename (the old one is kept as `cusp-node.old`), then restart the login service, whose stop
 *      drains in-flight requests first.
 *
 * `--auto on|off` installs or removes a daily job (launchd agent or systemd user timer) that runs `update --yes`.
 * Releases come from the same place install.sh uses: $CUSP_DOWNLOAD_BASE, else the repository's latest GitHub
 * release; `--version X` pins `releases/download/vX`.
 */
import { createHash, verify as verifySignature } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";

import { NODE_VERSION } from "../../src/version";
import { run, type Run } from "./hardware";
import { serviceKind, serviceStatus, startService, stopService, type ServiceKind } from "./service";

export const DEFAULT_REPO = "https://github.com/Adityaakr/cusp-market";
export const UPDATE_LABEL = "network.cusp.node.update";
export const UPDATE_UNIT = "cusp-node-update";

/**
 * PEM of the Ed25519 public key that signs each release's SHA256SUMS; install.sh carries the same key.
 * $CUSP_RELEASE_PUBKEY replaces it (for a mirror or a test release); no setting turns the check off.
 */
export const BUILTIN_RELEASE_PUBKEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAI+tKRv42UttI1le1r0clCDIGKYc/BajXfytrb2OK/Hg=
-----END PUBLIC KEY-----`;

export function releaseKey(env: NodeJS.ProcessEnv = process.env): string {
  return env.CUSP_RELEASE_PUBKEY?.trim() || BUILTIN_RELEASE_PUBKEY;
}

/** Releases come over HTTPS; plain HTTP only from this machine (tests, a local mirror). */
export function secureBase(base: string): boolean {
  try {
    const u = new URL(base);
    return u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
}

/** Whether `sigB64` (base64 of a raw 64-byte Ed25519 signature) signs `data` under the PEM public key. */
export function signatureValid(data: Buffer, sigB64: string, keyPem: string): boolean {
  try {
    const sig = Buffer.from(sigB64.trim(), "base64");
    return sig.length === 64 && verifySignature(null, data, keyPem, sig);
  } catch {
    return false;
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface Release {
  base: string;
  version: string;
  commit: string | null;
  /** SHA-256 of the VERSION file as served, to compare with the signed SHA256SUMS. */
  versionSha256: string;
}

/** Where releases are downloaded from: an explicit base, $CUSP_DOWNLOAD_BASE, a pinned version, or the latest. */
export function releaseBase(o: { base?: string; version?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const env = o.env ?? process.env;
  if (o.base) return o.base.replace(/\/+$/, "");
  if (env.CUSP_DOWNLOAD_BASE) return env.CUSP_DOWNLOAD_BASE.replace(/\/+$/, "");
  const repo = (env.CUSP_REPO ?? DEFAULT_REPO).replace(/\/+$/, "");
  return o.version ? `${repo}/releases/download/v${o.version.replace(/^v/, "")}` : `${repo}/releases/latest/download`;
}

/** The release asset name install.sh and build-binaries.sh use for this machine. */
export function assetName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  const os = platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : null;
  const cpu = arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : null;
  if (!os || !cpu) throw new Error(`no cusp-node release for ${platform}-${arch}`);
  return `cusp-node-${os}-${cpu}`;
}

/** Compare dotted versions numerically: 1 if a > b, -1 if a < b, 0 if equal. Pre-release tags sort before releases. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core, pre] = v.replace(/^v/, "").split("-", 2);
    return { nums: core!.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: pre ?? null };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  return x.pre > y.pre ? 1 : -1;
}

/** `SHA256SUMS` lines: "<hex>  <name>" (sha256sum) or "<hex> *<name>" (binary mode). */
export function parseSums(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split("\n")) {
    const r = /^([0-9a-f]{64})\s+\*?(\S+)\s*$/i.exec(line.trim());
    if (r) m.set(r[2]!, r[1]!.toLowerCase());
  }
  return m;
}

async function getText(f: Fetch, url: string): Promise<string> {
  const r = await f(url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`GET ${url}: HTTP ${r.status}`);
  return r.text();
}

export async function latestRelease(f: Fetch, base: string): Promise<Release> {
  const raw = await getText(f, `${base}/VERSION`);
  const text = raw.trim();
  const [version, commit] = text.split(/\s+/);
  if (!version || !/^v?\d+(\.\d+)*(-[\w.]+)?$/.test(version)) throw new Error(`${base}/VERSION does not hold a version: ${JSON.stringify(text.slice(0, 80))}`);
  return { base, version: version.replace(/^v/, ""), commit: commit ?? null, versionSha256: createHash("sha256").update(raw).digest("hex") };
}

/** The binary to replace: this process when it is the compiled cusp-node, else null (installed from source). */
export function installedBinary(execPath = process.execPath): string | null {
  return /^cusp-node(-[\w-]+)?$/.test(basename(execPath)) ? execPath : null;
}

export interface UpdateDeps {
  fetch: Fetch;
  say: (s: string) => void;
  /** Path of the binary to replace; null when cusp-node runs from source. */
  binary: string | null;
  current: string;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Runs `<file> version` and returns its first line, or null if it does not run. */
  probe?: (file: string) => string | null;
  /** Release signing key (PEM); default: the built-in key or $CUSP_RELEASE_PUBKEY. */
  releaseKey?: string;
  /** Restart the login service if it runs; returns what it did. */
  restart?: () => Promise<string | null>;
}

export interface UpdateOptions {
  check?: boolean;
  force?: boolean;
  version?: string;
  base?: string;
}

export interface UpdateResult {
  code: number;
  from: string;
  to: string | null;
  updated: boolean;
}

function probeBinary(file: string): string | null {
  const r = spawnSync(file, ["version"], { encoding: "utf8", timeout: 30_000 });
  return r.status === 0 ? (r.stdout.split("\n")[0] ?? "").trim() : null;
}

export async function selfUpdate(o: UpdateOptions, d: UpdateDeps): Promise<UpdateResult> {
  const base = releaseBase({ base: o.base, version: o.version });
  const res: UpdateResult = { code: 1, from: d.current, to: null, updated: false };
  if (!secureBase(base)) {
    d.say(`releases are only downloaded over https: ${base}`);
    return res;
  }
  let rel: Release;
  try {
    rel = await latestRelease(d.fetch, base);
  } catch (e) {
    d.say(`could not read the latest release: ${(e as Error).message}`);
    return res;
  }
  res.to = rel.version;
  const cmp = compareVersions(rel.version, d.current);
  const wanted = o.force || !!o.version ? cmp !== 0 || o.force : cmp > 0;
  if (!wanted) {
    d.say(cmp === 0 ? `cusp-node ${d.current} is the latest (${base})` : `cusp-node ${d.current} is newer than the release at ${base} (${rel.version}); nothing to do`);
    res.code = 0;
    return res;
  }
  d.say(`cusp-node ${rel.version}${rel.commit ? ` (${rel.commit})` : ""} is available; this is ${d.current}`);
  if (o.check) {
    res.code = 0;
    return res;
  }
  if (!d.binary) {
    d.say("this cusp-node runs from source; update it by running the installer again: curl -fsSL https://cusp-app.08quant.workers.dev/install.sh | sh");
    return res;
  }

  const name = assetName(d.platform, d.arch);
  let expected: string | undefined;
  let sums: string;
  try {
    sums = await getText(d.fetch, `${base}/SHA256SUMS`);
  } catch (e) {
    d.say(`could not read ${base}/SHA256SUMS: ${(e as Error).message}`);
    return res;
  }
  let sig: string;
  try {
    sig = await getText(d.fetch, `${base}/SHA256SUMS.sig`);
  } catch {
    d.say(`${base} has no SHA256SUMS.sig; refusing an unsigned release`);
    return res;
  }
  if (!signatureValid(Buffer.from(sums), sig, d.releaseKey ?? releaseKey())) {
    d.say("SHA256SUMS is not signed by the release key; not updating");
    return res;
  }
  const signed = parseSums(sums);
  if (signed.get("VERSION") !== rel.versionSha256) {
    d.say(`${base}/VERSION does not match the signed SHA256SUMS; not updating`);
    return res;
  }
  d.say("  ✓ release signature verified");
  expected = signed.get(name);
  if (!expected) {
    d.say(`${base}/SHA256SUMS has no entry for ${name}; not updating`);
    return res;
  }
  d.say(`downloading ${name} …`);
  const r = await d.fetch(`${base}/${name}`, { signal: AbortSignal.timeout(600_000) });
  if (!r.ok) {
    d.say(`GET ${base}/${name}: HTTP ${r.status}`);
    return res;
  }
  const bytes = Buffer.from(await r.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) {
    d.say(`checksum mismatch for ${name}: got ${actual}, SHA256SUMS says ${expected}. Not updating.`);
    return res;
  }
  d.say(`  ✓ checksum verified (${actual.slice(0, 16)}…)`);

  const next = `${d.binary}.new`;
  const old = `${d.binary}.old`;
  writeFileSync(next, bytes, { mode: 0o755 });
  chmodSync(next, 0o755);
  const line = (d.probe ?? probeBinary)(next);
  if (!line || !line.includes(rel.version)) {
    rmSync(next, { force: true });
    d.say(`the new binary did not report version ${rel.version} (${line ?? "it did not run"}); kept ${d.current}`);
    return res;
  }
  if (existsSync(old)) rmSync(old, { force: true });
  renameSync(d.binary, old);
  try {
    renameSync(next, d.binary);
  } catch (e) {
    renameSync(old, d.binary);
    d.say(`could not put the new binary in place: ${(e as Error).message}; kept ${d.current}`);
    return res;
  }
  d.say(`  ✓ ${d.binary} is now cusp-node ${rel.version} (previous one kept as ${basename(old)})`);
  res.updated = true;
  res.code = 0;
  const restarted = await (d.restart ?? restartIfRunning)();
  if (restarted) d.say(`  ✓ ${restarted}`);
  else d.say("  the node is not running as a login service; restart `cusp-node start` yourself if it runs elsewhere");
  return res;
}

/** Restart the login service, if it is installed and running; its stop drains in-flight requests first. */
export async function restartIfRunning(r: Run = run): Promise<string | null> {
  const st = await serviceStatus(r);
  if (!st.installed || !st.running) return null;
  await stopService(r);
  const ok = (await startService(r)).ok;
  return ok ? `restarted the ${st.kind} service on the new version` : `stopped the ${st.kind} service but it did not start again: check \`cusp-node service status\``;
}

/* ---------- daily automatic updates ---------- */

export function autoUpdatePlist(bin: string, logDir: string, hour = 4, minute = 17): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${UPDATE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${bin.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>
    <string>update</string>
    <string>--yes</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>${hour}</integer>
    <key>Minute</key>
    <integer>${minute}</integer>
  </dict>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${join(logDir, "update.log")}</string>
  <key>StandardErrorPath</key>
  <string>${join(logDir, "update.log")}</string>
</dict>
</plist>
`;
}

export function autoUpdateUnits(bin: string, logDir: string): { service: string; timer: string } {
  const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "$$$$").replace(/%/g, "%%")}"`;
  return {
    service: `[Unit]
Description=Update cusp-node to the latest release

[Service]
Type=oneshot
ExecStart=${q(bin)} update --yes
StandardOutput=append:${join(logDir, "update.log")}
StandardError=append:${join(logDir, "update.log")}
`,
    timer: `[Unit]
Description=Check for a new cusp-node release every day

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
`,
  };
}

const launchdUpdatePath = (home = homedir()) => join(home, "Library", "LaunchAgents", `${UPDATE_LABEL}.plist`);
const systemdDir = (home = homedir()) => join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "systemd", "user");

export async function setAutoUpdate(on: boolean, bin: string, logDir: string, r: Run = run, kind?: ServiceKind): Promise<string> {
  const k = kind ?? (await serviceKind(r));
  mkdirSync(logDir, { recursive: true });
  if (k === "launchd") {
    const p = launchdUpdatePath();
    const domain = `gui/${userInfo().uid}`;
    await r("launchctl", ["bootout", `${domain}/${UPDATE_LABEL}`]);
    if (!on) {
      rmSync(p, { force: true });
      return "daily updates off (launchd job removed)";
    }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, autoUpdatePlist(bin, logDir, 3 + Math.floor(Math.random() * 3), Math.floor(Math.random() * 60)));
    const ok = (await r("launchctl", ["bootstrap", domain, p])) !== null;
    return ok ? `daily updates on (launchd job ${UPDATE_LABEL})` : `wrote ${p} but launchctl bootstrap failed`;
  }
  if (k === "systemd-user") {
    const dir = systemdDir();
    if (!on) {
      await r("systemctl", ["--user", "disable", "--now", `${UPDATE_UNIT}.timer`]);
      rmSync(join(dir, `${UPDATE_UNIT}.timer`), { force: true });
      rmSync(join(dir, `${UPDATE_UNIT}.service`), { force: true });
      await r("systemctl", ["--user", "daemon-reload"]);
      return "daily updates off (systemd timer removed)";
    }
    mkdirSync(dir, { recursive: true });
    const u = autoUpdateUnits(bin, logDir);
    writeFileSync(join(dir, `${UPDATE_UNIT}.service`), u.service);
    writeFileSync(join(dir, `${UPDATE_UNIT}.timer`), u.timer);
    await r("systemctl", ["--user", "daemon-reload"]);
    const ok = (await r("systemctl", ["--user", "enable", "--now", `${UPDATE_UNIT}.timer`])) !== null;
    return ok ? `daily updates on (systemd timer ${UPDATE_UNIT}.timer)` : "wrote the systemd timer but could not enable it";
  }
  return "no launchd or systemd here: run `cusp-node update` yourself (or from cron)";
}

export const UPDATE_HELP = `cusp-node update [options]

Replace this cusp-node with the latest release: checks VERSION, verifies the download against SHA256SUMS, tests the
new binary, swaps it in (keeping cusp-node.old) and restarts the login service, whose stop drains requests first.

  --check            only say whether a newer release exists
  --version X        install release X (also older ones)
  --force            reinstall even if this is already the latest
  --base URL         release location (default $CUSP_DOWNLOAD_BASE, else the latest GitHub release)
  --auto on|off      daily automatic updates (launchd job or systemd user timer)
  --yes              no questions (used by the daily job)
`;

export async function updateMain(argv: string[], homeDir: string): Promise<number> {
  const o: UpdateOptions = {};
  let auto: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[++i];
      if (!v) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--check") o.check = true;
    else if (a === "--force") o.force = true;
    else if (a === "--version") o.version = val();
    else if (a === "--base") o.base = val();
    else if (a === "--auto") auto = val();
    else if (a === "--yes" || a === "-y") continue;
    else if (a === "-h" || a === "--help") {
      process.stdout.write(UPDATE_HELP);
      return 0;
    } else {
      process.stderr.write(`unknown option ${a}\n\n${UPDATE_HELP}`);
      return 2;
    }
  }
  const say = (s: string) => process.stdout.write(`${s}\n`);
  const binary = installedBinary();
  if (auto !== null) {
    if (auto !== "on" && auto !== "off") throw new Error("--auto takes on or off");
    if (!binary) {
      say("this cusp-node runs from source; automatic updates need the installed binary (install.sh, binary method)");
      return 1;
    }
    say(await setAutoUpdate(auto === "on", binary, join(homeDir, "logs")));
    return 0;
  }
  const r = await selfUpdate(o, { fetch, say, binary, current: NODE_VERSION });
  return r.code;
}
