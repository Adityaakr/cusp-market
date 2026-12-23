/**
 * `cusp-node quickstart`: from nothing to a connected node in one guided run.
 *
 *   1. look at the machine (RAM, GPU) and size a model to it;
 *   2. reuse a running engine, or offer to install Ollama and pull the recommended model;
 *   3. `cusp-node init` against that engine (receipt key, model mapping, manifest pin);
 *   4. offer `cusp-node register` (stake and offers on devnet), which can wait: an unregistered node already gets
 *      admission canaries, so the operator sees results before staking (docs/spec.md section 5);
 *   5. start the node as a login service (launchd or systemd), or in the foreground;
 *   6. ask the gateway itself whether this node's key is connected, and say what happens next.
 *
 * Every question has a default, so `--yes` (or no terminal) runs it unattended.
 */
import { describeHardware, detectHardware, type Hardware } from "./hardware";
import { findEngines, type Fetch, type FoundEngine } from "./engines";
import { CATALOG, findModel, fitting, recommend, type CatalogModel } from "./models";
import { formatProgress, installPlan, ollamaInstalled, ollamaUp, OLLAMA_URL, pullModel, runAttached, startOllama } from "./ollama";
import { cuspHome, nodeCli, parseJsonOut, type NodeCli } from "./nodecli";
import { installService, serviceKind, type ServiceKind } from "./service";
import type { Ui } from "./ui";
import { join } from "node:path";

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

export const QUICKSTART_HELP = `cusp-node quickstart: set up and start a CUSP provider node in one run

Options:
  --yes              take every default without asking (also when there is no terminal)
  --gateway <url>    gateway to dial (default: the node's configured gateway; env CUSP_GATEWAY_URL)
  --engine <url>     use this OpenAI-compatible engine instead of detecting one
  --model <id|tag>   CUSP model id or Ollama tag to serve (default: sized to this machine)
  --no-ollama        never offer to install Ollama
  --no-service       do not install a login service; run in the foreground
  --register         run \`cusp-node register\` without asking   (--no-register: skip it)
  --wait <secs>      how long to wait for the gateway to see the node (default 90)
`;

export function parseQuickstartArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): QuickstartOptions | { help: true } {
  const o: QuickstartOptions = { yes: false, ollama: true, service: true, waitSecs: 90, gateway: env.CUSP_GATEWAY_URL || undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "-h" || a === "--help") return { help: true };
    else if (a === "-y" || a === "--yes") o.yes = true;
    else if (a === "--gateway") o.gateway = val();
    else if (a === "--engine") o.engine = val();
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

/** What `cusp-node status --json` reports that quickstart needs. Field names follow node/src (lane N1). */
export interface NodeStatus {
  signer?: string;
  provider?: string;
  gateway?: string;
  connection?: string;
  status?: string;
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
  detect: () => Promise<Hardware>;
  engines: () => Promise<FoundEngine[]>;
  /** Overridable for tests: the Ollama steps and service install. */
  ollama?: {
    installed: () => Promise<boolean>;
    install: (h: Hardware) => Promise<boolean>;
    start: () => Promise<boolean>;
    pull: (tag: string) => Promise<void>;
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
    pull: async (tag) => {
      let lastLine = "";
      let lastAt = 0;
      await pullModel(
        tag,
        (p) => {
          const line = formatProgress(p);
          const now = Date.now();
          // One line per status change, and at most one progress line every 5 s, so logs stay readable.
          if (line.split("  ")[0] !== lastLine.split("  ")[0] || now - lastAt > 5_000) {
            ui.say(`    ${line}`);
            lastLine = line;
            lastAt = now;
          }
        },
        fetchFn,
      );
    },
  };
}

/** Pick an engine model for a CUSP model on Ollama: the catalogue tag, or the first pulled tag of the same family. */
function ollamaTagFor(m: CatalogModel, pulled: string[]): string | null {
  const exact = pulled.find((t) => t === m.ollama || t === `${m.ollama}:latest`);
  return exact ?? null;
}

export async function quickstart(opts: QuickstartOptions, deps: QuickstartDeps): Promise<QuickstartResult> {
  const { ui, cli } = deps;
  const home = cuspHome({ ...process.env, ...cli.env });
  const ollama = deps.ollama ?? defaultOllama(ui, deps.fetch, home);
  const res: QuickstartResult = { code: 1, connected: false };

  ui.say("CUSP provider node quickstart (devnet: test USDC only, no real money)");

  ui.step("1/6 This machine");
  const hw = await deps.detect();
  ui.ok(describeHardware(hw));
  ui.ok(`gpu class: ${hw.gpuClass}`);
  if (hw.os === "windows") {
    ui.warn("Native Windows is not supported yet. Install WSL (`wsl --install`), open Ubuntu and run the installer there.");
    return res;
  }

  ui.step("2/6 Inference engine");
  let engineUrl = opts.engine;
  let engineName = "openai";
  let engineModel: string | undefined;
  let cuspModel: CatalogModel | undefined = opts.model ? findModel(opts.model) : undefined;
  if (opts.model && !cuspModel) ui.warn(`${opts.model} is not in the installer's catalogue; init will map it from the engine's model list`);

  if (!engineUrl) {
    const found = (await deps.engines()).filter((e) => e.models.length > 0 || e.engine === "ollama");
    if (found.length) {
      const choice = await ui.choose<FoundEngine | null>(
        "Found a running engine. Serve from it?",
        [...found.map((e) => ({ label: `${e.engine} at ${e.url}${e.version ? ` (v${e.version})` : ""}: ${e.models.length ? e.models.slice(0, 4).join(", ") : "no models yet"}`, value: e })), { label: "No, set up Ollama instead", value: null }],
        0,
      );
      if (choice) {
        engineUrl = choice.url;
        engineName = choice.engine;
        if (choice.engine !== "ollama") engineModel = choice.models[0];
      }
    }
  }
  if (engineUrl && !engineModel && engineName !== "ollama") {
    const found = await deps.engines();
    engineModel = found.find((e) => e.url === engineUrl)?.models[0];
  }

  if (!engineUrl || engineName === "ollama") {
    const rec = recommend(hw);
    if (rec?.engine === "vllm" && !opts.model) {
      ui.ok(rec.why);
      ui.say("    For vLLM, the Docker setup is the supported path: see docs/node/docker.md (compose.nvidia.yml).");
      ui.say("    Quickstart continues with Ollama, which also works on this GPU.");
    }
    const options = fitting(hw, "ollama");
    if (!options.length && !cuspModel) {
      ui.warn(`This machine has ${Math.floor(hw.modelMemoryMiB / 1024)} GB for a model; the smallest catalogue model needs ${CATALOG[0].needGiB} GB.`);
      ui.warn("Point quickstart at a remote engine with --engine <url>, or use a larger machine.");
      return res;
    }
    if (!cuspModel) {
      const ollamaRec = [...options].reverse().find((m) => m.launch) ?? options.at(-1)!;
      cuspModel = await ui.choose(
        `Model to serve (${Math.floor(hw.modelMemoryMiB / 1024)} GB available for a model)`,
        options.map((m) => ({ label: `${m.label}  ${m.id}  ${m.downloadGiB} GB download${m.launch ? "  (served at launch)" : ""}`, value: m })),
        options.indexOf(ollamaRec),
      );
    }
    if (!engineUrl) {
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
        const go = await ui.confirm(`Ollama is not installed. Install it with ${plan.describe}`, true);
        if (!go || !(await ollama.install(hw))) {
          ui.warn("Ollama was not installed. Start any OpenAI-compatible engine and run quickstart again with --engine <url>.");
          return res;
        }
        ui.ok("Ollama installed");
      }
      if (!(await ollama.start())) {
        ui.warn(`Ollama did not answer at ${OLLAMA_URL}. Check \`ollama serve\` and run quickstart again.`);
        return res;
      }
      engineUrl = OLLAMA_URL;
      engineName = "ollama";
      ui.ok(`Ollama is running at ${OLLAMA_URL} (v${(await ollamaUp(deps.fetch)) ?? "?"})`);
    }
    const pulled = (await deps.engines()).find((e) => e.engine === "ollama")?.models ?? [];
    engineModel = ollamaTagFor(cuspModel, pulled) ?? undefined;
    if (!engineModel) {
      const go = await ui.confirm(`Download ${cuspModel.label} (${cuspModel.ollama}, about ${cuspModel.downloadGiB} GB)?`, true);
      if (!go) {
        ui.warn(`Pull it later with \`ollama pull ${cuspModel.ollama}\` and run quickstart again.`);
        return res;
      }
      ui.say(`    pulling ${cuspModel.ollama} …`);
      await ollama.pull(cuspModel.ollama);
      engineModel = cuspModel.ollama;
      ui.ok(`${cuspModel.ollama} is ready`);
    } else ui.ok(`${engineModel} is already pulled`);
  }
  res.engine = { engine: engineName, url: engineUrl!, model: engineModel ?? "" };

  ui.step("3/6 Node identity and models (cusp-node init)");
  const initArgs = ["init", "--yes", "--engine", engineUrl!];
  if (engineModel) initArgs.push("--engine-model", engineModel);
  if (cuspModel) initArgs.push("--model", cuspModel.id);
  if (opts.gateway) initArgs.push("--gateway", opts.gateway);
  const initCode = await cli.attached(initArgs);
  if (initCode !== 0) {
    ui.warn(`cusp-node init exited with ${initCode}. Fix what it reported and run quickstart again; your keys in ${home} are kept.`);
    res.code = initCode;
    return res;
  }
  const st = parseJsonOut<NodeStatus>((await cli.captured(["status", "--json", "--offline"], 20_000)).stdout) ?? {};
  res.signer = st.signer;
  res.provider = st.provider;
  res.gateway = opts.gateway ?? st.gateway;
  if (st.signer) ui.ok(`receipt key ${st.signer}`);
  if (st.provider) ui.ok(`provider authority ${st.provider}`);
  ui.ok(`keys are in ${home}: back them up (\`cusp-node backup\` or the desktop app). Losing the provider key loses its stake.`);

  ui.step("4/6 Register on devnet (optional now)");
  ui.say("    Unregistered nodes connect and get admission canaries, so you can see results before staking.");
  ui.say("    Registering stakes 10 test USDC and posts your prices on the CUSP devnet program; then real traffic is routed.");
  const doRegister = opts.register ?? (await ui.confirm("Register now?", false));
  if (doRegister) {
    const code = await cli.attached(["register"]);
    if (code === 0) ui.ok("registered");
    else ui.warn(`cusp-node register exited with ${code}; run it again later. The node still starts unregistered.`);
  } else ui.ok("skipped; run `cusp-node register` whenever you are ready");

  ui.step("5/6 Start the node");
  const svc = deps.service ?? {
    kind: () => serviceKind(),
    install: (env: Record<string, string>) =>
      installService({ bin: cli.argv[0], prefixArgs: cli.argv.slice(1), home, logDir: join(home, "logs"), env }),
  };
  const kind = opts.service ? await svc.kind() : "none";
  let foreground = false;
  if (kind !== "none" && (await ui.confirm(`Run the node as a ${kind === "launchd" ? "login item (launchd)" : "systemd user service"} so it restarts on its own?`, true))) {
    const env: Record<string, string> = { CUSP_HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" };
    if (opts.gateway) env.CUSP_GATEWAY_URL = opts.gateway;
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
    ui.warn("cusp-node status did not report the receipt key or gateway, so quickstart cannot ask the gateway. Check `cusp-node status`.");
    res.code = fg ? await fg : 0;
    return res;
  }
  const view = await waitConnected(deps.fetch, res.gateway, res.signer, opts.waitSecs);
  res.connected = !!view?.connected;
  res.gatewayStatus = view?.status ?? null;
  if (res.connected) {
    ui.ok(`connected to ${httpBase(res.gateway)} as ${view!.status ?? "unknown status"}`);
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
    const r = await quickstart(opts, { ui, fetch, cli: nodeCli(), detect: () => detectHardware(), engines: () => findEngines() });
    return r.code;
  } finally {
    ui.close();
  }
}
