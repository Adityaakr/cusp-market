/**
 * Keep the node running across reboots and logins: a launchd agent on macOS, a systemd user unit on Linux. Both run
 * `cusp-node start` as the operator (never root) and restart it if it exits with an error. Where neither exists (WSL
 * without systemd, a container) quickstart runs the node in the foreground instead.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";

import { run, type Run } from "./hardware";

export const LAUNCHD_LABEL = "network.cusp.node";
export const SYSTEMD_UNIT = "cusp-node.service";

export interface ServiceSpec {
  /** Absolute path of the `cusp-node` executable. */
  bin: string;
  /** Extra leading args, for a `node /path/cli.js` style launch. */
  prefixArgs?: string[];
  home: string;
  logDir: string;
  /** Environment passed to the node: CUSP_NODE_HOME, PATH and friends. */
  env: Record<string, string>;
  /** On stop the node takes no new requests and waits this long for in-flight ones (`--drain-timeout`). Default 30. */
  drainSeconds?: number;
}

export const DEFAULT_DRAIN_SECONDS = 30;
/** `cusp-node start --drain-timeout N`, so a stop or restart finishes the requests in flight first. */
const startArgs = (s: ServiceSpec) => ["start", "--drain-timeout", String(s.drainSeconds ?? DEFAULT_DRAIN_SECONDS)];
/** How long the service manager waits after SIGTERM before it kills the node: the drain plus margin. */
export const stopTimeout = (s: ServiceSpec) => (s.drainSeconds ?? DEFAULT_DRAIN_SECONDS) + 15;

export type ServiceKind = "launchd" | "systemd-user" | "none";

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function launchdPlist(s: ServiceSpec): string {
  const args = [s.bin, ...(s.prefixArgs ?? []), ...startArgs(s)].map((a) => `    <string>${xml(a)}</string>`).join("\n");
  const env = Object.entries(s.env)
    .map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ExitTimeOut</key>
  <integer>${stopTimeout(s)}</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>${xml(join(s.logDir, "node.log"))}</string>
  <key>StandardErrorPath</key>
  <string>${xml(join(s.logDir, "node.log"))}</string>
</dict>
</plist>
`;
}

/** systemd quotes: wrap in double quotes, escape backslash, quote, dollar and percent. */
const sdq = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "$$$$").replace(/%/g, "%%")}"`;

export function systemdUnit(s: ServiceSpec): string {
  const exec = [s.bin, ...(s.prefixArgs ?? []), ...startArgs(s)].map(sdq).join(" ");
  const env = Object.entries(s.env)
    .map(([k, v]) => `Environment=${sdq(`${k}=${v}`)}`)
    .join("\n");
  return `[Unit]
Description=CUSP provider node (cusp-node start)
Documentation=https://github.com/Adityaakr/cusp-market/tree/main/docs/node
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
ExecStart=${exec}
${env}
Restart=on-failure
RestartSec=10
KillSignal=SIGTERM
TimeoutStopSec=${stopTimeout(s)}
StandardOutput=append:${join(s.logDir, "node.log")}
StandardError=append:${join(s.logDir, "node.log")}
# The node needs no privileges: it and its children can never gain any, and its files are the operator's alone.
NoNewPrivileges=yes
RestrictSUIDSGID=yes
LockPersonality=yes
UMask=0077

[Install]
WantedBy=default.target
`;
}

export function launchdPath(home = homedir()): string {
  return join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
}

export function systemdPath(home = homedir()): string {
  return join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "systemd", "user", SYSTEMD_UNIT);
}

export async function serviceKind(r: Run = run): Promise<ServiceKind> {
  if (process.platform === "darwin") return "launchd";
  if (process.platform === "linux") {
    // `systemctl --user` needs a running user manager; WSL without systemd and most containers have none.
    const out = await r("systemctl", ["--user", "is-system-running"]);
    if (out !== null && !/offline/.test(out)) return "systemd-user";
    if (out === null && (await r("systemctl", ["--user", "show-environment"])) !== null) return "systemd-user";
  }
  return "none";
}

export interface ServiceResult {
  kind: ServiceKind;
  path: string | null;
  ok: boolean;
  detail: string;
}

export async function installService(s: ServiceSpec, r: Run = run, kind?: ServiceKind): Promise<ServiceResult> {
  const k = kind ?? (await serviceKind(r));
  mkdirSync(s.logDir, { recursive: true });
  if (k === "launchd") {
    const p = launchdPath();
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, launchdPlist(s));
    const domain = `gui/${userInfo().uid}`;
    await r("launchctl", ["bootout", `${domain}/${LAUNCHD_LABEL}`]);
    const ok = (await r("launchctl", ["bootstrap", domain, p])) !== null;
    return { kind: k, path: p, ok, detail: ok ? `launchd agent ${LAUNCHD_LABEL} loaded; starts at login` : `wrote ${p} but launchctl bootstrap failed` };
  }
  if (k === "systemd-user") {
    const p = systemdPath();
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, systemdUnit(s));
    await r("systemctl", ["--user", "daemon-reload"]);
    const ok = (await r("systemctl", ["--user", "enable", "--now", SYSTEMD_UNIT])) !== null;
    // Lingering keeps the user manager (and the node) up without a login session; it may need polkit or sudo.
    const linger = (await r("loginctl", ["enable-linger", userInfo().username])) !== null;
    return {
      kind: k,
      path: p,
      ok,
      detail: ok
        ? `systemd user unit ${SYSTEMD_UNIT} enabled${linger ? " (lingering on: runs without a login)" : "; run `sudo loginctl enable-linger $USER` to keep it running after logout"}`
        : `wrote ${p} but systemctl --user enable failed`,
    };
  }
  return { kind: k, path: null, ok: false, detail: "no launchd or systemd user manager here; run `cusp-node start` yourself (tmux, nohup or a container)" };
}

export async function uninstallService(r: Run = run, kind?: ServiceKind): Promise<ServiceResult> {
  const k = kind ?? (await serviceKind(r));
  if (k === "launchd") {
    const p = launchdPath();
    await r("launchctl", ["bootout", `gui/${userInfo().uid}/${LAUNCHD_LABEL}`]);
    if (existsSync(p)) rmSync(p);
    return { kind: k, path: p, ok: true, detail: `removed ${LAUNCHD_LABEL}` };
  }
  if (k === "systemd-user") {
    const p = systemdPath();
    await r("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT]);
    if (existsSync(p)) rmSync(p);
    await r("systemctl", ["--user", "daemon-reload"]);
    return { kind: k, path: p, ok: true, detail: `removed ${SYSTEMD_UNIT}` };
  }
  return { kind: k, path: null, ok: true, detail: "no service installed" };
}

/** Start or stop an installed service without removing it (the desktop app's Start and Stop). */
export async function startService(r: Run = run, kind?: ServiceKind): Promise<ServiceResult> {
  const k = kind ?? (await serviceKind(r));
  if (k === "launchd") {
    const p = launchdPath();
    if (!existsSync(p)) return { kind: k, path: p, ok: false, detail: "no launchd agent installed (cusp-node service install)" };
    const domain = `gui/${userInfo().uid}`;
    // bootstrap fails when already loaded; kickstart then (re)starts it either way.
    await r("launchctl", ["bootstrap", domain, p]);
    const ok = (await r("launchctl", ["kickstart", `${domain}/${LAUNCHD_LABEL}`])) !== null;
    return { kind: k, path: p, ok, detail: ok ? "started" : "launchctl kickstart failed" };
  }
  if (k === "systemd-user") {
    const ok = (await r("systemctl", ["--user", "start", SYSTEMD_UNIT])) !== null;
    return { kind: k, path: systemdPath(), ok, detail: ok ? "started" : "systemctl --user start failed" };
  }
  return { kind: k, path: null, ok: false, detail: "no service manager here" };
}

export async function stopService(r: Run = run, kind?: ServiceKind): Promise<ServiceResult> {
  const k = kind ?? (await serviceKind(r));
  if (k === "launchd") {
    // bootout unloads until the next login or `service start`; the plist stays, so login start-up is kept.
    await r("launchctl", ["bootout", `gui/${userInfo().uid}/${LAUNCHD_LABEL}`]);
    return { kind: k, path: launchdPath(), ok: true, detail: "stopped" };
  }
  if (k === "systemd-user") {
    const ok = (await r("systemctl", ["--user", "stop", SYSTEMD_UNIT])) !== null;
    return { kind: k, path: systemdPath(), ok, detail: ok ? "stopped" : "systemctl --user stop failed" };
  }
  return { kind: k, path: null, ok: false, detail: "no service manager here" };
}

export async function serviceStatus(r: Run = run, kind?: ServiceKind): Promise<{ kind: ServiceKind; installed: boolean; running: boolean }> {
  const k = kind ?? (await serviceKind(r));
  if (k === "launchd") {
    const out = await r("launchctl", ["print", `gui/${userInfo().uid}/${LAUNCHD_LABEL}`]);
    return { kind: k, installed: existsSync(launchdPath()), running: !!out && /state = running/.test(out) };
  }
  if (k === "systemd-user") {
    const out = await r("systemctl", ["--user", "is-active", SYSTEMD_UNIT]);
    return { kind: k, installed: existsSync(systemdPath()), running: out?.trim() === "active" };
  }
  return { kind: k, installed: false, running: false };
}

/** The service manager's own pid for the node, when the service runs. */
export async function servicePid(r: Run = run, kind?: ServiceKind): Promise<number | null> {
  const k = kind ?? (await serviceKind(r));
  const out = k === "launchd" ? await r("launchctl", ["print", `gui/${userInfo().uid}/${LAUNCHD_LABEL}`]) : k === "systemd-user" ? await r("systemctl", ["--user", "show", "-p", "MainPID", SYSTEMD_UNIT]) : null;
  const pid = Number(/(?:^\s*pid = |MainPID=)(\d+)/m.exec(out ?? "")?.[1] ?? 0);
  return pid > 0 ? pid : null;
}

/** Whether the installed service runs the node in `home` (one machine can hold several node directories). */
export function serviceIsFor(home: string, kind: ServiceKind): boolean {
  const p = kind === "launchd" ? launchdPath() : kind === "systemd-user" ? systemdPath() : null;
  if (!p || !existsSync(p)) return false;
  const text = readFileSync(p, "utf8");
  return kind === "launchd" ? text.includes(`<key>CUSP_NODE_HOME</key>\n    <string>${xml(home)}</string>`) : text.includes(`Environment=${sdq(`CUSP_NODE_HOME=${home}`)}`);
}
