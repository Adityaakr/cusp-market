/**
 * The `cusp-node` subcommands this package owns: `quickstart`, `service`, `doctor`, `backup`, `engines`
 * and `cloud` (node/cloud). The node core's CLI (node/src, lane N1) hands these names to `runInstallCommand`; everything else is the core's.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { cloud, CLOUD_HELP } from "../../cloud/src/command";
import { wantsHelp } from "../../src/help";
import { findEngines } from "./engines";
import { detectLocalModels } from "./local-models";
import { describeHardware, detectHardware } from "./hardware";
import { recommend } from "./models";
import { cuspHome, gatewayFromEnv, nodeCli, readIdentity } from "./nodecli";
import { gatewayView, QUICKSTART_HELP, quickstartMain } from "./quickstart";
import { restartMain } from "./restart";
import { installService, serviceStatus, startService, stopService, uninstallService } from "./service";
import { fitting } from "./models";

export const INSTALL_COMMANDS = ["quickstart", "service", "doctor", "backup", "engines", "update", "cloud", "models", "restart"] as const;
export type InstallCommand = (typeof INSTALL_COMMANDS)[number];

export const INSTALL_HELP = `  quickstart           set up an engine, init, optionally register, start, and wait until connected
  service <install|uninstall|start|stop|restart|status>   run the node at login (launchd on macOS, systemd --user on Linux)
  doctor [--json]      check this machine, engines, the service and the gateway connection
  backup [--out dir]   copy the node's keys to a folder you choose (keep it offline)
  update [--check] [--auto on|off]   install the latest release (checksum verified, service restarted with a drain)
  engines [--json]     running engines, models already on this machine (ready, or to publish), and the catalogue
                       models that fit; read-only: nothing is started or loaded
  models <catalog|list|inspect|add|publish|unpublish>   every model providers can serve and whether it fits here,
                       models already on this machine, one checked, a catalogue build added to this node, or any
                       other model that runs here served under your own name
  cloud <up|list|down|gpus>   rent a GPU at Runpod, Vast.ai, Lambda, Modal, AWS, Google Cloud, Akash or io.net and run a node on it
`;

const HELP_PAGES: Record<Exclude<InstallCommand, "quickstart" | "update" | "cloud" | "models">, string> = {
  service: `cusp-node service: run the node at login (launchd on macOS, systemd --user on Linux)

Usage: cusp-node service <command>

  install     Install the login service and start it
  uninstall   Stop the service and remove it (your keys stay)
  start       Start the installed service
  stop        Stop it; requests in flight finish first
  restart     Stop it, wait for requests in flight, and start it again
  status      Whether it is installed and running, as JSON (the default)
`,
  doctor: `cusp-node doctor: check this machine, its engines, the service and the gateway connection

Usage: cusp-node doctor [--json]

Changes nothing. Exits with 1 when a check fails.
`,
  backup: `cusp-node backup: copy the node's keys and config to a folder you choose

Usage: cusp-node backup [--out DIR]

  --out DIR   Where to copy them (default ./cusp-node-backup-<date>). Anyone with these files controls your provider
              identity and stake, so keep them offline.
`,
  engines: `cusp-node engines: running engines, models already on this machine, and the catalogue models that fit

Usage: cusp-node engines [--json]

Read-only: nothing is started or loaded.
`,
  restart: `cusp-node restart: restart the running node

Usage: cusp-node restart [--home DIR]

The node stops taking requests, finishes the ones in flight, and connects again. A node that runs as a login service
is restarted through launchd or systemd. If no node is running, it says so and starts nothing.
`,
};

/** The page for one setup command. */
export async function installHelp(cmd: InstallCommand): Promise<string> {
  switch (cmd) {
    case "quickstart":
      return QUICKSTART_HELP;
    case "update":
      return (await import("./update")).UPDATE_HELP;
    case "models":
      return (await import("./models-cmd")).MODELS_HELP;
    case "cloud":
      return CLOUD_HELP;
    default:
      return HELP_PAGES[cmd];
  }
}

export function isInstallCommand(c: string | undefined): c is InstallCommand {
  return !!c && (INSTALL_COMMANDS as readonly string[]).includes(c);
}

async function service(args: string[]): Promise<number> {
  const sub = args[0] ?? "status";
  const cli = nodeCli();
  const home = cuspHome();
  if (sub === "install") {
    const env: Record<string, string> = { CUSP_NODE_HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" };
    const r = await installService({ bin: cli.argv[0], prefixArgs: cli.argv.slice(1), home, logDir: join(home, "logs"), env });
    console.log(r.detail);
    return r.ok ? 0 : 1;
  }
  if (sub === "uninstall") {
    const r = await uninstallService();
    console.log(r.detail);
    return 0;
  }
  if (sub === "start" || sub === "stop") {
    const r = sub === "start" ? await startService() : await stopService();
    console.log(r.detail);
    return r.ok ? 0 : 1;
  }
  if (sub === "restart") return restart(args.slice(1));
  if (sub === "status") {
    const s = await serviceStatus();
    console.log(JSON.stringify(s));
    return 0;
  }
  console.error("usage: cusp-node service <install|uninstall|start|stop|restart|status>");
  return 2;
}

async function restart(args: string[]): Promise<number> {
  const i = args.indexOf("--home");
  const home = i >= 0 && args[i + 1] ? args[i + 1]! : process.env.CUSP_NODE_HOME || process.env.CUSP_HOME || cuspHome();
  return restartMain(home, { inPlace: async () => (await import("../../src/cli")).main(["restart", "--home", home]) });
}

/** Copy every file in the node home except logs into `out`, owner-only. Returns the files copied. */
export function backupKeys(home: string, out: string): string[] {
  if (!existsSync(home)) throw new Error(`${home} does not exist; run cusp-node init first`);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  chmodSync(out, 0o700);
  const copied: string[] = [];
  for (const name of readdirSync(home)) {
    const src = join(home, name);
    if (name === "logs" || !statSync(src).isFile()) continue;
    const dst = join(out, name);
    copyFileSync(src, dst);
    chmodSync(dst, 0o600);
    copied.push(name);
  }
  return copied;
}

async function backup(args: string[]): Promise<number> {
  const i = args.indexOf("--out");
  const stamp = new Date().toISOString().slice(0, 10);
  const out = resolve(i >= 0 && args[i + 1] ? args[i + 1] : `cusp-node-backup-${stamp}`);
  try {
    const files = backupKeys(cuspHome(), out);
    console.log(`copied ${files.length} files to ${out} (mode 700):\n  ${files.join("\n  ")}`);
    console.log("Anyone with these files controls your provider identity and stake. Keep them offline.");
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
}

async function doctor(args: string[] = []): Promise<number> {
  let bad = 0;
  const json = args.includes("--json");
  const checks: { ok: boolean; check: string }[] = [];
  const line = (ok: boolean, s: string) => {
    if (!ok) bad++;
    checks.push({ ok, check: s });
    if (!json) console.log(`${ok ? "ok  " : "FAIL"}  ${s}`);
  };
  const hw = await detectHardware();
  line(true, describeHardware(hw));
  const rec = recommend(hw);
  line(!!rec, rec ? `recommended: ${rec.model.id} on ${rec.engine}` : "no catalogue model fits this machine");
  const engines = await findEngines();
  line(engines.length > 0, engines.length ? `engines: ${engines.map((e) => `${e.engine}@${e.url} [${e.models.join(", ") || "no models"}]`).join("; ")}` : "no engine on the default ports (ollama 11434, llama-server 8080, vLLM 8000, SGLang 30000, LM Studio 1234)");
  const svc = await serviceStatus();
  line(svc.kind === "none" || svc.installed, `service: ${svc.kind}${svc.kind === "none" ? " (run cusp-node start yourself)" : `, installed=${svc.installed}, running=${svc.running}`}`);
  const id = readIdentity(cuspHome());
  line(id.configured && !!id.signer, id.configured ? `node ${cuspHome()}: receipt key ${id.signer}, provider ${id.provider}, models ${id.models.join(", ") || "none"}` : `no node set up in ${cuspHome()} (run cusp-node quickstart)`);
  const gw = gatewayFromEnv() ?? id.api;
  if (id.signer && gw) {
    const v = await gatewayView(fetch, gw, id.signer);
    line(!!v?.connected, v ? `gateway ${gw}: connected=${v.connected} status=${v.status}` : `gateway ${gw} unreachable`);
  }
  if (json) console.log(JSON.stringify({ ok: bad === 0, checks }));
  return bad ? 1 : 0;
}

/** Machine-readable view for the desktop app's model picker. */
async function engines(args: string[]): Promise<number> {
  const hw = await detectHardware();
  const found = await findEngines();
  const rec = recommend(hw);
  const local = await detectLocalModels({ engines: found, hardware: hw });
  const view = {
    hardware: { summary: describeHardware(hw), gpuClass: hw.gpuClass, modelMemoryMiB: hw.modelMemoryMiB },
    engines: found,
    local,
    recommended: rec ? { id: rec.model.id, engine: rec.engine, pull: rec.model.ollama?.pull ?? null, why: rec.why } : null,
    catalog: fitting(hw).map((m) => ({ id: m.id, label: m.label, pull: m.ollama!.pull, downloadGiB: m.ollama!.downloadGiB, launch: m.launch })),
  };
  if (args.includes("--json")) console.log(JSON.stringify(view));
  else {
    console.log(view.hardware.summary);
    for (const e of found) console.log(`${e.engine} at ${e.url}: ${e.models.join(", ") || "no models"}`);
    if (!found.length) console.log("no engine running on the default ports");
    if (local.length) console.log("already on this machine:");
    for (const m of local) console.log(`  ${m.servable ? "ready  " : m.publishable ? "publish" : "no     "}  ${m.name}: ${m.note}`);
    if (rec) console.log(`recommended: ${rec.model.id} (${rec.why})`);
  }
  return 0;
}

export async function runInstallCommand(cmd: InstallCommand, args: string[]): Promise<number> {
  // Before anything else: `service uninstall --help` must not uninstall.
  if (wantsHelp(args)) {
    process.stdout.write(await installHelp(cmd));
    return 0;
  }
  switch (cmd) {
    case "quickstart":
      return quickstartMain(args);
    case "service":
      return service(args);
    case "doctor":
      return doctor(args);
    case "backup":
      return backup(args);
    case "engines":
      return engines(args);
    case "update": {
      const { updateMain } = await import("./update");
      return updateMain(args, cuspHome());
    }
    case "restart":
      return restart(args);
    case "cloud":
      return cloud(args);
    case "models": {
      const { modelsMain } = await import("./models-cmd");
      const { ollamaCreate } = await import("./ollama");
      return modelsMain(args, { home: cuspHome(), cli: nodeCli(), create: ollamaCreate });
    }
  }
}
