/**
 * `cusp-node quickstart`: from nothing to a connected node in one guided run.
 *
 *   1. look at the machine (RAM, GPU) and size a model to it;
 *   2. reuse a running engine, or offer to install Ollama and pull a catalogue build that fits;
 *   3. `cusp-node init` against that engine (receipt key, provider wallet, model to manifest mapping);
 *   4. offer `cusp-node register` (stake and offers on devnet) when this build has it. It can wait: an unregistered
 *      node already connects and gets admission canaries (docs/spec.md section 5);
 *   5. start the node as a login service (launchd or systemd), or in the foreground;
 *   6. ask the gateway itself whether this node's key is connected, and say what happens next.
 *
 * Every question has a default, so `--yes` (or no terminal) runs it unattended.
 */
import { join } from "node:path";

import { findEngines, identifyEngine, type Fetch, type FoundEngine } from "./engines";
import { describeHardware, detectHardware, type Hardware } from "./hardware";
import { CATALOG, findModel, fitting, recommend, smallestOllamaNeed, type CatalogModel } from "./models";
import { cuspHome, gatewayFromEnv, nodeCli, readIdentity, type NodeCli, type NodeIdentity } from "./nodecli";
import { formatProgress, installPlan, ollamaInstalled, ollamaUp, OLLAMA_URL, pullModel, runAttached, startOllama } from "./ollama";
import { installService, serviceKind, type ServiceKind } from "./service";
import type { Ui } from "./ui";

export interface QuickstartOptions {
  yes: boolean;
  gateway?: string;
  engine?: string;
  model?: string;
  ollama: boolean;
  service: boolean;
  register?: boolean;
  /** Seconds to wait for the gateway to report the node connected. */
  waitSecs: number;
}

export const QUICKSTART_HELP = `cusp-node quickstart: set up and start a CUSP provider node in one run (devnet)

Options:
  --yes              take every default without asking (also when there is no terminal)
  --api <url>        gateway base URL (default: the node's built-in gateway; env CUSP_API)
  --engine <url>     use this engine (any standard chat-completions server) instead of detecting one
  --model <id>       CUSP model id to serve, e.g. qwen/qwen3-8b (default: sized to this machine)
  --no-ollama        never offer to install Ollama
  --no-service       do not install a login service; run in the foreground
  --register         run \`cusp-node register\` without asking   (--no-register: skip it)
  --wait <secs>      how long to wait for the gateway to see the node (default 90)
`;

export function parseQuickstartArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): QuickstartOptions | { help: true } {
  const o: QuickstartOptions = { yes: false, ollama: true, service: true, waitSecs: 90, gateway: gatewayFromEnv(env) };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "-h" || a === "--help") return { help: true };
    else if (a === "-y" || a === "--yes") o.yes = true;
    else if (a === "--api" || a === "--gateway") o.gateway = val();
    else if (a === "--engine" || a === "--engine-url") o.engine = val();
    else if (a === "--model") o.model = val();
    else if (a === "--no-ollama") o.ollama = false;
    else if (a === "--no-service" || a === "--foreground") o.service = false;
    else if (a === "--register") o.register = true;
    else if (a === "--no-register") o.register = false;
    else if (a === "--wait") o.waitSecs = Number(val());
    else throw new Error(`unknown option ${a} (see cusp-node quickstart --help)`);
  }
  return o;
}

/** `wss://api.example/v1/node/connect` or `https://api.example/` → `https://api.example`. */
export function httpBase(gateway: string): string {
  return gateway
    .trim()
    .replace(/^ws(s?):\/\//, "http$1://")
    .replace(/\/v1\/node\/connect.*$/, "")
    .replace(/\/+$/, "");
}

/** node/src/engines/types.ts names. */
export function engineKind(e: FoundEngine["engine"]): string {
  return e === "openai" ? "openai-compatible" : e;
}

export interface GatewayView {
  connected: boolean;
  status: string | null;
  endpoints?: { model?: string; routable?: boolean; reason?: string | null }[];
}

export async function gatewayView(fetchFn: Fetch, gateway: string, signer: string): Promise<GatewayView | null> {
  try {
    const r = await fetchFn(`${httpBase(gateway)}/v1/node/status?signer=${encodeURIComponent(signer)}`, { signal: AbortSignal.timeout(5_000) });
    if (!r.ok) return null;
    return (await r.json()) as GatewayView;
  } catch {
    return null;
  }
}

export async function waitConnected(fetchFn: Fetch, gateway: string, signer: string, secs: number, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<GatewayView | null> {
  const until = Date.now() + secs * 1000;
  let last: GatewayView | null = null;
  do {
    last = await gatewayView(fetchFn, gateway, signer);
    if (last?.connected) return last;
    await sleep(1_000);
  } while (Date.now() < until);
  return last;
}

export interface QuickstartDeps {
  ui: Ui;
  fetch: Fetch;
  cli: NodeCli;
  home: string;
  detect: () => Promise<Hardware>;
  engines: () => Promise<FoundEngine[]>;
  /** Identify the engine at an operator-given URL (default: probe its APIs). */
  identify?: (url: string) => Promise<FoundEngine | null>;
  /** Reads config.json and the receipt key after init (overridable for tests). */
  identity?: (home: string) => NodeIdentity;
  ollama?: {
    installed: () => Promise<boolean>;
    install: (h: Hardware) => Promise<boolean>;
    start: () => Promise<boolean>;
    pull: (name: string, url?: string) => Promise<void>;
  };
  service?: { kind: () => Promise<ServiceKind>; install: (env: Record<string, string>) => Promise<{ ok: boolean; detail: string }> };
  /** Run `cusp-node start` in the foreground; resolves when it exits. */
  foreground?: () => Promise<number>;
}

export interface QuickstartResult {
  code: number;
  engine?: { engine: string; url: string; model: string };
  signer?: string;
  provider?: string;
  gateway?: string;
  service?: string;
  connected: boolean;
  gatewayStatus?: string | null;
}

function defaultOllama(ui: Ui, fetchFn: Fetch, home: string): NonNullable<QuickstartDeps["ollama"]> {
  return {
    installed: () => ollamaInstalled(),
    install: async (h) => {
      const plan = await installPlan(h);
      if (!plan) return false;
      for (const c of plan.commands) if ((await runAttached(c.cmd, c.args)) !== 0) return false;
      return true;
    },
    start: () => startOllama(join(home, "logs"), fetchFn),
    pull: async (name, url = OLLAMA_URL) => {
      let lastKey = "";
      let lastAt = 0;
      await pullModel(
        name,
        (p) => {
          const line = formatProgress(p);
          const key = line.split("  ")[0];
          const now = Date.now();
          // One line per status change, and at most one progress line every 5 s, so logs stay readable.
          if (key !== lastKey || now - lastAt > 5_000) {
            ui.say(`    ${line}`);
            lastKey = key;
            lastAt = now;
          }
        },
        fetchFn,
        url,
      );
    },
  };
}

export async function quickstart(opts: QuickstartOptions, deps: QuickstartDeps): Promise<QuickstartResult> {
  const { ui, cli, home } = deps;
  const ollama = deps.ollama ?? defaultOllama(ui, deps.fetch, home);
  const identity = deps.identity ?? readIdentity;
  const res: QuickstartResult = { code: 1, connected: false };

  ui.say("CUSP provider node quickstart (Solana devnet: test USDC only, no real money)");

  ui.step("1/6 This machine");
  const hw = await deps.detect();
  ui.ok(describeHardware(hw));
  ui.ok(`gpu class: ${hw.gpuClass}`);
  if (hw.os === "windows") {
    ui.warn("Native Windows is not supported yet. Install WSL (`wsl --install`), open Ubuntu and run the installer there.");
    return res;
  }

  ui.step("2/6 Inference engine");
  let cuspModel: CatalogModel | undefined;
  if (opts.model) {
    cuspModel = findModel(opts.model);
    if (!cuspModel) ui.warn(`${opts.model} is not in the catalogue; init will try to map the engine's models itself`);
  }
  let engine: FoundEngine | null = null;
  if (opts.engine) {
    const url = opts.engine.replace(/\/+$/, "").replace(/\/v1$/, "");
    engine = (await (deps.identify ?? ((u: string) => identifyEngine(deps.fetch, u)))(url)) ?? null;
    if (!engine) {
      ui.warn(`nothing answers at ${url}/v1/models; start the engine and run quickstart again`);
      return res;
    }
    ui.ok(`${engine.engine} at ${engine.url}: ${engine.models.join(", ") || "no models yet"}`);
  } else {
    const found = (await deps.engines()).filter((e) => e.models.length > 0 || e.engine === "ollama");
    if (found.length) {
      engine = await ui.choose<FoundEngine | null>(
        "Found a running engine. Serve from it?",
        [
          ...found.map((e) => ({ label: `${e.engine} at ${e.url}${e.version ? ` (v${e.version})` : ""}: ${e.models.length ? e.models.slice(0, 4).join(", ") : "no models yet"}`, value: e })),
          { label: "No, set up Ollama instead", value: null },
        ],
        0,
      );
    }
  }

  const ollamaPath = !engine || engine.engine === "ollama";
  if (ollamaPath) {
    const rec = recommend(hw);
    if (rec?.engine === "vllm" && !opts.model) {
      ui.ok(rec.why);
      ui.say("    vLLM runs best from the Docker setup: docs/node/docker.md (compose.nvidia.yml). Quickstart continues with Ollama, which also uses this GPU.");
    }
    const options = fitting(hw, "ollama");
    if (cuspModel && !cuspModel.ollama) {
      ui.warn(`${cuspModel.label} has no Ollama build in the catalogue (vLLM only); see docs/node/docker.md`);
      return res;
    }
    // A pinned build the engine already serves is used as is: the engine may run on another machine (--engine), and
    // an operator who pulled a build has already chosen it.
    const present = engine ? CATALOG.filter((m) => m.ollama && engine!.models.includes(m.ollama.pull)) : [];
    if (!cuspModel && present.length) {
      const fits = present.filter((m) => options.includes(m));
      const def = fits.at(-1) ?? present.at(-1)!;
      cuspModel = await ui.choose(
        `${engine!.engine} at ${engine!.url} already serves ${present.length === 1 ? "a pinned build" : "pinned builds"}. Model to serve`,
        present.map((m) => ({ label: `${m.label}  ${m.id}  ${m.ollama!.quantization}${options.includes(m) || opts.engine ? "" : "  (more than this machine's memory)"}`, value: m })),
        present.indexOf(def),
      );
    }
    if (!cuspModel) {
      if (!options.length) {
        ui.warn(`This machine has ${Math.floor(hw.modelMemoryMiB / 1024)} GB for a model; the smallest catalogue build needs ${smallestOllamaNeed()} GB.`);
        ui.warn("Point quickstart at a bigger machine's engine with --engine <url>, or use a larger machine.");
        return res;
      }
      const def = [...options].reverse().find((m) => m.launch) ?? options.at(-1)!;
      cuspModel = await ui.choose(
        `Model to serve (${Math.floor(hw.modelMemoryMiB / 1024)} GB available for a model)`,
        options.map((m) => ({ label: `${m.label}  ${m.id}  ${m.ollama!.quantization}, about ${m.ollama!.downloadGiB} GB${m.launch ? "  (served at launch)" : ""}`, value: m })),
        options.indexOf(def),
      );
    }
    if (!engine) {
      if (!(await ollama.installed())) {
        if (!opts.ollama) {
          ui.warn("No engine found and --no-ollama was given. Start an engine (Ollama, llama-server, vLLM, LM Studio) and run quickstart again.");
          return res;
        }
        const plan = await installPlan(hw);
        if (!plan) {
          ui.warn("No Ollama installer for this system; start an engine yourself and pass --engine <url>.");
          return res;
        }
        if (!(await ui.confirm(`Ollama is not installed. Install it with ${plan.describe}`, true)) || !(await ollama.install(hw))) {
          ui.warn("Ollama was not installed. Start any engine with the standard chat-completions API and run quickstart again with --engine <url>.");
          return res;
        }
        ui.ok("Ollama installed");
      }
      if (!(await ollama.start())) {
        ui.warn(`Ollama did not answer at ${OLLAMA_URL}. Check \`ollama serve\` and run quickstart again.`);
        return res;
      }
      ui.ok(`Ollama is running at ${OLLAMA_URL} (v${(await ollamaUp(deps.fetch)) ?? "?"})`);
      engine = { engine: "ollama", url: OLLAMA_URL, version: null, models: [] };
    }
    const build = cuspModel.ollama!;
    const pulled = engine.models.length ? engine.models : ((await deps.engines()).find((e) => e.engine === "ollama" && e.url === engine!.url)?.models ?? []);
    if (pulled.some((t) => t.toLowerCase() === build.pull.toLowerCase() || t.toLowerCase() === `${build.pull.toLowerCase()}:latest`)) {
      ui.ok(`${build.pull} is already pulled`);
    } else {
      if (!(await ui.confirm(`Download ${cuspModel.label} (${build.pull}, about ${build.downloadGiB} GB)? It is the exact build the catalogue pins.`, true))) {
        ui.warn(`Pull it later with \`ollama pull ${build.pull}\` and run quickstart again.`);
        return res;
      }
      ui.say(`    pulling ${build.pull} …`);
      await ollama.pull(build.pull, engine.url);
      ui.ok(`${build.pull} is ready`);
    }
    res.engine = { engine: "ollama", url: engine.url, model: build.pull };
  } else {
    res.engine = { engine: engine!.engine, url: engine!.url, model: engine!.models[0] ?? "" };
  }

  ui.step("3/6 Node keys and models (cusp-node init)");
  const before = identity(home);
  const initArgs = ["init", "--engine-url", res.engine.url, "--engine", engineKind(res.engine.engine as FoundEngine["engine"])];
  if (opts.gateway) initArgs.push("--api", httpBase(opts.gateway));
  if (!ollamaPath && cuspModel && res.engine.model) initArgs.push("--map", `${res.engine.model}=${cuspModel.id}`);
  if (before.configured) initArgs.push("--force");
  const initCode = await cli.attached(initArgs);
  if (initCode !== 0) {
    ui.warn(`cusp-node init exited with ${initCode}. Fix what it reported and run quickstart again; keys in ${home} are kept.`);
    res.code = initCode;
    return res;
  }
  const id = identity(home);
  res.signer = id.signer ?? undefined;
  res.provider = id.provider ?? undefined;
  res.gateway = opts.gateway ? httpBase(opts.gateway) : (id.api ?? undefined);
  ui.ok(`serving ${id.models.join(", ") || "no catalogue model"}`);
  ui.ok(`keys are in ${home}. Back them up with \`cusp-node backup\` or the desktop app: losing the provider wallet loses its stake and earnings.`);

  ui.step("4/6 Register on devnet (optional now)");
  ui.say("    Unregistered nodes connect and get admission canaries, so you can see results before staking.");
  ui.say("    Registering stakes 10 test USDC and posts your prices on the CUSP devnet program; then buyers' traffic is routed.");
  const help = (await cli.captured(["help"], 10_000)).stdout;
  if (!/\bregister\b/.test(help)) {
    ui.ok("this cusp-node build has no `register` yet; the node runs unregistered until it does");
  } else if (opts.register ?? (await ui.confirm("Register now?", false))) {
    const code = await cli.attached(["register"]);
    if (code === 0) ui.ok("registered");
    else ui.warn(`cusp-node register exited with ${code}; run it again later. The node still starts unregistered.`);
  } else ui.ok("skipped; run `cusp-node register` whenever you are ready");

  ui.step("5/6 Start the node");
  const svc = deps.service ?? {
    kind: () => serviceKind(),
    install: (env: Record<string, string>) => installService({ bin: cli.argv[0], prefixArgs: cli.argv.slice(1), home, logDir: join(home, "logs"), env }),
  };
  const kind = opts.service ? await svc.kind() : "none";
  let foreground = false;
  if (kind !== "none" && (await ui.confirm(`Run the node as a ${kind === "launchd" ? "login item (launchd)" : "systemd user service"} so it restarts on its own?`, true))) {
    const env: Record<string, string> = { CUSP_NODE_HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" };
    const r = await svc.install(env);
    if (r.ok) {
      ui.ok(r.detail);
      res.service = kind;
    } else {
      ui.warn(`${r.detail}; starting in the foreground instead`);
      foreground = true;
    }
  } else foreground = true;

  let fg: Promise<number> | null = null;
  if (foreground) {
    ui.ok("starting `cusp-node start` in this terminal (Ctrl-C stops it)");
    fg = (deps.foreground ?? (() => cli.attached(["start"])))();
  }

  ui.step("6/6 Connected?");
  if (!res.signer || !res.gateway) {
    ui.warn("could not read the receipt key or gateway from the node directory, so quickstart cannot ask the gateway. Check `cusp-node status`.");
    res.code = fg ? await fg : 0;
    return res;
  }
  const view = await waitConnected(deps.fetch, res.gateway, res.signer, opts.waitSecs);
  res.connected = !!view?.connected;
  res.gatewayStatus = view?.status ?? null;
  if (res.connected) {
    ui.ok(`connected to ${res.gateway} as ${view!.status ?? "unknown status"} (receipt key ${res.signer})`);
    for (const e of view!.endpoints ?? []) ui.say(`    ${e.model}: ${e.routable ? "routable" : `not routed yet (${e.reason ?? "pending"})`}`);
    ui.say("");
    ui.say("  Next: `cusp-node status` shows requests and earnings; docs/node/README.md explains admission, scoring and payouts.");
    res.code = 0;
  } else {
    ui.warn(`the gateway does not see this node after ${opts.waitSecs}s. Check \`cusp-node status\` and ${join(home, "logs", "node.log")}.`);
    res.code = 3;
  }
  if (fg) res.code = (await fg) || res.code;
  return res;
}

export async function quickstartMain(argv: string[]): Promise<number> {
  const { terminalUi } = await import("./ui");
  let opts: QuickstartOptions | { help: true };
  try {
    opts = parseQuickstartArgs(argv);
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    return 2;
  }
  if ("help" in opts) {
    process.stdout.write(QUICKSTART_HELP);
    return 0;
  }
  const ui = terminalUi({ yes: opts.yes });
  try {
    const r = await quickstart(opts, { ui, fetch, cli: nodeCli(), home: cuspHome(), detect: () => detectHardware(), engines: () => findEngines() });
    return r.code;
  } finally {
    ui.close();
  }
}
