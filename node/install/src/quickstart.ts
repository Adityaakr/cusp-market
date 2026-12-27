/**
 * `cusp-node quickstart`: from nothing to a connected node in one guided run.
 *
 *   1. look at the machine (RAM, GPU) and size a model to it;
 *   2. reuse a running engine, or offer to install Ollama and pull a catalogue build that fits; any other model on this
 *      machine can be published under the provider's own name instead (publish.ts);
 *   3. `cusp-node init` against that engine (receipt key, provider wallet, model to manifest mapping);
 *   4. offer `cusp-node register` (stake and offers on devnet) when this build has it. It can wait: an unregistered
 *      node already connects and gets admission canaries (docs/spec.md section 5);
 *   5. start the node as a login service (launchd or systemd), or in the foreground;
 *   6. ask the gateway itself whether this node's key is connected, and say what happens next.
 *
 * Every question has a default, so `--yes` (or no terminal) runs it unattended. For agents: `--provider <address>`
 * links the owner's wallet by address (no key on this machine), `--dry-run` changes nothing and prints what it would
 * do, and `--json` prints one JSON result on stdout (progress goes to stderr). Staking runs only with `--register`.
 */
import { join } from "node:path";

import { findEngines, identifyEngine, type Fetch, type FoundEngine } from "./engines";
import { describeHardware, detectHardware, type Hardware } from "./hardware";
import { aaScore, CATALOG, catalogPicks, defaultPick, defaultPrice, findModel, fitOf, fitting, forPhones, ollamaBuild, paramsLabel, recommend, smallestOllamaNeed, type CatalogModel, type CatalogPick } from "./models";
import { cuspHome, gatewayFromEnv, nodeCli, readIdentity, type NodeCli, type NodeIdentity } from "./nodecli";
import { formatProgress, installPlan, ollamaCreate, ollamaInstalled, ollamaUp, OLLAMA_URL, pullModel, runAttached, startOllama } from "./ollama";
import { detectLocalModels, shellWord, type LocalModel } from "./local-models";
import { expandPath, inspectModelPath, ModelPathError, type PathModel } from "./model-path";
import { initWith, prepare, PublishError, type Prepared, type PublishDeps } from "./publish";
import { installService, serviceKind, type ServiceKind } from "./service";
import type { Ui } from "./ui";
import { dashboardUrl } from "../../src/dashboard";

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
  /** The owner's wallet address, passed to `cusp-node init --provider`: the authority key never touches this machine. */
  provider?: string;
  /** Change nothing: detect, choose, and print the commands a real run would run. */
  dryRun?: boolean;
  /** Print the result as JSON on stdout. */
  json?: boolean;
  /** A GGUF file or model folder to serve (imported into Ollama without a download). */
  modelPath?: string;
  /** `<handle>/<model>`: the name to publish a model outside the catalogue under. */
  as?: string;
}

export const QUICKSTART_HELP = `cusp-node quickstart: set up and start a CUSP provider node in one run

Options:
  --yes              take every default without asking (also when there is no terminal)
  --api <url>        gateway base URL (default: the node's built-in gateway; env CUSP_API)
  --engine-url <url> use this running engine (vLLM, Ollama, llama.cpp, SGLang, LM Studio or any server with the
                     standard chat-completions API) instead of detecting one (env CUSP_ENGINE_URL; --engine is the same)
  --model-path <p>   serve this GGUF file (imported into Ollama, no download); a model folder is served by the server
                     that has it loaded (env CUSP_MODEL_PATH; ~ is expanded). A model the catalogue does not list is
                     loaded, timed and published under your own name
  --as <name>        that name, <handle>/<model> (default: asked for, or made from the file name)
  --model <id>       CUSP model id to serve, e.g. qwen/qwen3-8b (default: a model already on this machine that the
                     catalogue lists, else a download sized to this machine)
  --provider <addr>  link your wallet by address (env CUSP_PROVIDER); without it init makes a wallet on this machine
  --no-ollama        never offer to install Ollama
  --no-service       do not install a login service; run in the foreground
  --register         run \`cusp-node register\` without asking   (--no-register: skip it)
  --wait <secs>      how long to wait for the gateway to see the node (default 90)
  --dry-run          change nothing: detect, choose, and print the commands a real run would run
  --json             print the result as one JSON object on stdout (progress goes to stderr)
`;

export function parseQuickstartArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): QuickstartOptions | { help: true } {
  const o: QuickstartOptions = { yes: false, ollama: true, service: true, waitSecs: 90, gateway: gatewayFromEnv(env), ...(env.CUSP_PROVIDER ? { provider: env.CUSP_PROVIDER } : {}), ...(env.CUSP_ENGINE_URL ? { engine: env.CUSP_ENGINE_URL } : {}), ...(env.CUSP_MODEL_PATH ? { modelPath: env.CUSP_MODEL_PATH } : {}) };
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
    else if (a === "--provider") o.provider = val();
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--model-path") o.modelPath = val();
    else if (a === "--as") o.as = val();
    else if (a === "--json") o.json = true;
    else throw new Error(`unknown option ${a} (see cusp-node quickstart --help)`);
  }
  if (o.modelPath && o.engine) throw new Error("--model-path and --engine-url are two different sources: give one");
  if (o.provider !== undefined && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(o.provider)) throw new Error("--provider must be a wallet address (base58 public key), never a key or seed phrase");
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
    /** `ollama create <name>` from a local GGUF file: copies it into Ollama's store, loads nothing. */
    create?: typeof ollamaCreate;
  };
  service?: { kind: () => Promise<ServiceKind>; install: (env: Record<string, string>) => Promise<{ ok: boolean; detail: string }> };
  /** Run `cusp-node start` in the foreground; resolves when it exits. */
  foreground?: () => Promise<number>;
  /** Overrides for publish.ts, for tests. */
  publish?: Partial<PublishDeps>;
  /** Models already on this machine (default: detectLocalModels, read-only). */
  local?: (hw: Hardware, engines: FoundEngine[]) => Promise<LocalModel[]>;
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
  /** Models found on this machine before any download. */
  local?: LocalModel[];
  /** The model chosen: a CUSP id, and whether it was already on this machine. */
  model?: { id: string | null; fromMachine: boolean; downloadGiB?: number; community?: boolean };
  /** --dry-run: what a real run would have done, in order. */
  planned?: string[];
  dryRun?: boolean;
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
    create: ollamaCreate,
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

/** --dry-run: the same deps, with every action that changes the machine replaced by a line in `planned`. */
function dryRunDeps(deps: QuickstartDeps, ollama: NonNullable<QuickstartDeps["ollama"]>, planned: string[]): { deps: QuickstartDeps; ollama: NonNullable<QuickstartDeps["ollama"]> } {
  const note = (s: string) => planned.push(s);
  return {
    deps: {
      ...deps,
      cli: { ...deps.cli, attached: async (args) => (note(`cusp-node ${args.join(" ")}`), 0) },
      service: { kind: deps.service?.kind ?? (() => serviceKind()), install: async () => (note("cusp-node service install (installs the login service and starts the node)"), { ok: true, detail: "would install the login service and start the node" }) },
      foreground: async () => (note("cusp-node start"), 0),
    },
    ollama: {
      installed: ollama.installed,
      install: async () => (note("install Ollama"), true),
      start: async () => (note("start Ollama"), true),
      pull: async (name) => void note(`ollama pull ${name}`),
      create: async (name, path) => (note(`ollama create ${name} from ${path}`), true),
    },
  };
}

/**
 * "Better for this machine": a catalogue pick for this machine's memory that is not already here, offered beside a
 * model already on this machine (no download) when that one is legacy or not a pick itself.
 */
export function betterChoices(hw: Hardware, here: CatalogModel[]): CatalogPick[] {
  const picks = catalogPicks(hw);
  if (!here.length || here.every((m) => !m.legacy && picks.some((p) => p.model.id === m.id))) return [];
  return picks.filter((p) => !here.some((m) => m.id === p.model.id)).slice(0, 2);
}

/** One "better for this machine" line: the pick, its download, its roles, and its index score beside the model here. */
export function betterLabel(p: CatalogPick, against: CatalogModel | null): string {
  const m = p.model;
  const best = m.bestFor?.length ? `  best for ${m.bestFor.join(", ")}` : "";
  const aa = aaScore(m);
  const theirs = against ? aaScore(against) : null;
  const vs = against ? (theirs !== null && aa !== null ? ` vs ${theirs} for ${against.label}` : ` vs ${against.label}`) + (against.legacy ? " (legacy)" : "") : "";
  return `Better for this machine: ${m.label} (${m.ollama!.downloadGiB} GB download), the catalogue's ${p.roles.join(" and ").toLowerCase()}${aa !== null ? ` - AA index ${aa}${vs}` : vs ? ` -${vs}` : ""}${best}`;
}

export async function quickstart(opts: QuickstartOptions, realDeps: QuickstartDeps): Promise<QuickstartResult> {
  const res: QuickstartResult = { code: 1, connected: false };
  let ollama = realDeps.ollama ?? defaultOllama(realDeps.ui, realDeps.fetch, realDeps.home);
  let deps = realDeps;
  if (opts.dryRun) {
    res.dryRun = true;
    res.planned = [];
    ({ deps, ollama } = dryRunDeps(realDeps, ollama, res.planned));
  }
  const { ui, cli, home } = deps;
  const identity = deps.identity ?? readIdentity;

  ui.say(`CUSP provider node quickstart${opts.dryRun ? ": dry run, nothing on this machine changes" : ""}`);

  ui.step("1/6 This machine");
  const hw = await deps.detect();
  ui.ok(describeHardware(hw));
  ui.ok(`gpu class: ${hw.gpuClass}`);
  if (hw.os === "windows") {
    ui.warn("Native Windows is not supported yet. Install WSL (`wsl --install`), open Ubuntu and run the installer there.");
    return res;
  }
  if (hw.phone) {
    ui.ok(`a phone: it is offered phone models only, serves one request at a time with a 4096-token context, and only while charging, on Wi-Fi and with the battery under 40 °C`);
    if (hw.phone.termux) ui.say("    The node reads the battery and Wi-Fi through Termux:API: install the Termux:API app and run `pkg install termux-api`.");
  }

  /** Install Ollama if the operator agrees, and start it. False (with the reason said) when there is none to use. */
  const ensureOllama = async (): Promise<boolean> => {
    if (!(await ollama.installed())) {
      if (!opts.ollama) {
        ui.warn("No engine found and --no-ollama was given. Start an engine (Ollama, llama-server, vLLM, LM Studio) and run quickstart again.");
        return false;
      }
      const plan = await installPlan(hw);
      if (!plan) {
        ui.warn("No Ollama installer for this system; start an engine yourself and pass --engine <url>.");
        return false;
      }
      if (!(await ui.confirm(`Ollama is not installed. Install it with ${plan.describe}`, true)) || !(await ollama.install(hw))) {
        ui.warn("Ollama was not installed. Start any engine with the standard chat-completions API and run quickstart again with --engine <url>.");
        return false;
      }
      ui.ok(opts.dryRun ? "would install Ollama" : "Ollama installed");
    }
    if (!(await ollama.start())) {
      ui.warn(`Ollama did not answer at ${OLLAMA_URL}. Check \`ollama serve\` and run quickstart again.`);
      return false;
    }
    ui.ok(opts.dryRun ? `would start Ollama at ${OLLAMA_URL}` : `Ollama is running at ${OLLAMA_URL} (v${(await ollamaUp(deps.fetch)) ?? "?"})`);
    return true;
  };

  ui.step("2/6 Inference engine");
  let cuspModel: CatalogModel | undefined;
  if (opts.model) {
    cuspModel = findModel(opts.model);
    if (!cuspModel) ui.warn(`${opts.model} is not in the catalogue; init will try to map the engine's models itself`);
    else if (hw.phone && !forPhones(cuspModel)) {
      // A computer-size model on a phone would load slowly if at all, then run hot and drain it.
      ui.warn(`${cuspModel.label} is made for computers, not phones. A phone serves phone models only: cusp-node models catalog --tier phone lists them.`);
      return res;
    } else {
      if (cuspModel.caution) ui.say(`    ${cuspModel.caution}`);
      if (cuspModel.licenceNote) ui.say(`    licence: ${cuspModel.licenceNote.text} ${cuspModel.licenceNote.url}`);
    }
  }
  let engine: FoundEngine | null = null;
  /** A model already on this machine that the operator chose to serve. */
  let localPick: LocalModel | null = null;
  /** A model outside the catalogue to publish: a path, or its name on this machine. */
  let publish: string | null = null;
  /** A GGUF file the operator pointed to, imported into Ollama under `importName`. */
  let fileImport: PathModel | null = null;
  let engineUrl = opts.engine;
  let modelPath = opts.modelPath;
  let running: FoundEngine[] | null = null;
  if (!engineUrl && !modelPath) {
    running = await deps.engines();
    const local = await (deps.local ?? ((h: Hardware, e: FoundEngine[]) => detectLocalModels({ fetch: deps.fetch, engines: e, hardware: h })))(hw, running).catch(() => [] as LocalModel[]);
    res.local = local;
    const ready = local.filter((m) => m.servable && (!cuspModel || m.model?.id === cuspModel.id));
    if (local.length) {
      ui.ok(`models already on this machine: ${local.length}`);
      for (const m of local) ui.say(`    ${m.servable ? "ready  " : m.publishable ? "publish" : "no     "} ${m.name}${m.sizeGiB ? ` (${m.sizeGiB} GB)` : ""}: ${m.note}${m.servable && m.model && findModel(m.model.id)?.legacy ? " (legacy: a newer catalogue model serves this machine better)" : ""}${m.fits === false ? "; more than this machine's memory for a model" : ""}`);
    }
    // Any other chat model here can be served too, under the provider's own name.
    const others = cuspModel ? [] : local.filter((m) => m.publishable);
    const POINT = { label: "Use a model file or folder I point to, or a running server's URL", value: "point" as const };
    let declined = false;
    let pick: LocalModel | null | "point" | CatalogPick = null;
    // A newer, better catalogue pick for this machine, offered beside a legacy (or non-pick) model already here.
    const readyModels = ready.map((m) => findModel(m.model!.id)).filter((m): m is CatalogModel => !!m);
    const better = cuspModel ? [] : betterChoices(hw, readyModels);
    if (ready.length || (others.length && ui.interactive)) {
      const def = Math.max(0, ready.findIndex((m) => m.fits !== false));
      pick = await ui.choose<LocalModel | null | "point" | CatalogPick>(
        "Already on this machine (no download). Serve one of these?",
        [
          ...ready.map((m) => ({ label: `${m.model!.label} ${m.quantization ?? ""} from ${m.source === "openai" ? "the engine" : m.source} (${m.name})${m.exact ? ", the pinned build" : ""}, no download${findModel(m.model!.id)?.legacy ? " (legacy)" : ""}`, value: m })),
          ...better.map((p) => ({ label: betterLabel(p, ready[def] ? (findModel(ready[def]!.model!.id) ?? null) : null), value: p })),
          ...others.map((m) => ({ label: `${m.name}${m.sizeGiB ? ` (${m.sizeGiB} GB${m.fits === false ? ", tight on this machine" : ""})` : ""}: publish it under your own name`, value: m })),
          { label: "No, download a catalogue build instead", value: null },
          POINT,
        ],
        !ready.length || (ready[def]!.fits === false && fitting(hw, "ollama").length) ? ready.length + better.length + others.length : def,
      );
      if (pick && typeof pick === "object" && "roles" in pick) {
        cuspModel = pick.model;
        pick = null;
      } else if (!ui.interactive && better.length && pick && pick !== "point" && pick.servable) {
        // Nobody was asked (--yes, no terminal): the model already here is served, and the better pick is said aloud.
        const here = findModel(pick.model!.id) ?? null;
        for (const p of better) ui.say(`    ${betterLabel(p, here)}. Serve it instead: cusp-node quickstart --model ${p.model.id}`);
      }
      declined = pick === null;
    } else if (ui.interactive) {
      pick = await ui.choose<null | "point">("Model to serve", [{ label: "Download a catalogue build sized to this machine", value: null }, POINT], 0);
    }
    if (pick === "point") {
      const answer = (await ui.ask("Path to a .gguf file or model folder, or the URL of a running inference server", "")).trim();
      if (!answer) {
        ui.warn("nothing given; run quickstart again with --model-path <file> or --engine-url <url>");
        return res;
      }
      if (/^https?:\/\//i.test(answer)) engineUrl = answer;
      else modelPath = answer;
    } else if (pick?.publishable) publish = pick.url || !pick.path ? pick.name : pick.path;
    else localPick = pick;
    if (localPick) {
      cuspModel = findModel(localPick.model!.id);
      engine = running.find((e) => (localPick!.source === "ollama" ? e.engine === "ollama" : e.url === localPick!.url)) ?? null;
    } else if (declined) {
      engine = running.find((e) => e.engine === "ollama") ?? null;
    }
    const found = localPick || declined || engineUrl || modelPath || publish ? [] : running.filter((e) => e.models.length > 0 || e.engine === "ollama");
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
  if (modelPath) {
    let pm: PathModel;
    try {
      pm = await inspectModelPath(modelPath, hw);
    } catch (e) {
      if (!(e instanceof ModelPathError)) throw e;
      ui.warn(e.message);
      res.code = 2;
      return res;
    }
    res.local = [pm];
    const m = pm.meta;
    ui.ok(`${expandPath(modelPath)}: ${pm.format.toUpperCase()}${m.architecture ? `, ${m.architecture}` : ""}${m.name ? `, ${m.name}` : ""}${m.sizeLabel ? ` ${m.sizeLabel}` : ""}, ${pm.quantization ?? "unknown quantization"}${pm.sizeGiB ? `, ${pm.sizeGiB} GB` : ""}`);
    if (pm.servable) {
      ui.ok(pm.note);
      if (pm.fits === false) ui.warn(`it needs more than the ${Math.floor(hw.modelMemoryMiB / 1024)} GB this machine has for a model; it may run slowly or fail admission`);
      fileImport = pm;
      cuspModel = findModel(pm.model!.id);
      running ??= await deps.engines();
      engine = running.find((e) => e.engine === "ollama") ?? null;
    } else if (pm.publishable) {
      ui.ok("not a catalogue build: it will be served under your own name");
      publish = pm.path;
    } else {
      ui.warn(pm.note);
      return res;
    }
  }
  if (engineUrl) {
    const url = engineUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
    engine = (await (deps.identify ?? ((u: string) => identifyEngine(deps.fetch, u)))(url)) ?? null;
    if (!engine) {
      ui.warn(`nothing answers at ${url}/v1/models; start the engine and run quickstart again`);
      return res;
    }
    ui.ok(`${engine.engine} at ${engine.url}: ${engine.models.join(", ") || "no models yet"}`);
  }

  let published: Prepared | null = null;
  if (publish && opts.dryRun) {
    ui.ok(`would hash ${publish}, load it, time a real answer and publish it${opts.as ? ` as ${opts.as}` : " under your own name"}`);
    res.planned!.push(`cusp-node models publish ${shellWord(publish)}${opts.as ? ` --as ${opts.as}` : ""}`);
    res.model = { id: opts.as ?? null, fromMachine: true, community: true };
    res.code = 0;
    ui.say("");
    ui.say("  Dry run: nothing was installed, downloaded, registered or started.");
    return res;
  }
  if (publish) {
    try {
      const was = identity(home);
      published = await prepare(
        { target: publish, as: opts.as },
        { ui, fetch: deps.fetch, hw, api: httpBase(opts.gateway ?? was.api ?? "https://api.cusp.fi"), provider: opts.provider ?? was.provider, nodeEngine: null, handle: null, engines: deps.engines, local: async () => res.local ?? [], ensureOllama, ...(ollama.create ? { create: ollama.create } : {}), ...deps.publish },
      );
    } catch (e) {
      if (!(e instanceof PublishError)) throw e;
      ui.warn(e.message);
      return res;
    }
  }

  let downloaded = false;
  const ollamaPath = published ? false : fileImport ? true : localPick ? localPick.source === "ollama" : !engine || engine.engine === "ollama";
  const importName = fileImport ? `cusp-${fileImport.model!.id.split("/")[1]}-${(fileImport.quantization ?? "gguf").toLowerCase()}` : null;
  if (ollamaPath) {
    const rec = recommend(hw);
    if (rec?.engine === "vllm" && !opts.model) {
      ui.ok(rec.why);
      ui.say("    vLLM runs best from the Docker setup: docs/node/docker.md (compose.nvidia.yml). Quickstart continues with Ollama, which also uses this GPU.");
    }
    const options = fitting(hw, "ollama");
    if (cuspModel && !ollamaBuild(cuspModel)) {
      if (cuspModel.ollama) ui.warn(`${cuspModel.label}: Ollama cannot load its pinned GGUF${cuspModel.ollama.needs ? ` (it needs ${cuspModel.ollama.needs})` : ""}. Serve it with \`llama-server -hf ${cuspModel.ollama.pull.replace(/^hf\.co\//, "")} --jinja\` and run quickstart again with --engine-url http://127.0.0.1:8080`);
      else ui.warn(`${cuspModel.label} has no Ollama build in the catalogue (${cuspModel.vllm ? "vLLM only; see docs/node/docker.md" : "MLX only: serve it with mlx_lm.server and pass --engine-url"})`);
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
      if (!options.length && hw.phone) {
        const phoneModels = CATALOG.filter((m) => m.tier === "phone");
        ui.warn(`This phone has about ${Math.floor(hw.modelMemoryMiB / 1024)} GB for a model, and no phone model in the catalogue fits it with Ollama.`);
        ui.warn(phoneModels.length ? "cusp-node models catalog --tier phone lists the phone models and the engine each one needs (some need llama.cpp: `pkg install llama-cpp`)." : "The catalogue has no phone models yet.");
        return res;
      }
      if (!options.length) {
        ui.warn(`This machine has ${Math.floor(hw.modelMemoryMiB / 1024)} GB for a model; the smallest catalogue build needs ${smallestOllamaNeed()} GB.`);
        ui.warn("Point quickstart at a bigger machine's engine with --engine <url>, or use a larger machine.");
        return res;
      }
      const def = defaultPick(options)!;
      // Ranked by fit: every build that fits fully, then the ones whose weights fit with a shorter context.
      const tight = CATALOG.filter((m) => ollamaBuild(m) && !options.includes(m) && !fitOf(m, hw).refused && fitOf(m, hw).builds.find((b) => b.build === "ollama")?.fit === "tight").sort((a, b) => a.ollama!.needGiB - b.ollama!.needGiB);
      const ranked = [...options, ...tight];
      const picks = catalogPicks(hw);
      const label = (m: CatalogModel) => {
        const b = m.ollama!;
        const badges = m.bestFor?.length ? `  best for ${m.bestFor.join(", ")}` : "";
        const lic = `${m.caution ? `  ${m.caution}` : ""}${m.licenceNote ? `  licence: ${m.licenceNote.text}` : ""}`;
        const pk = picks.find((p) => p.model.id === m.id);
        const mark = pk ? `  (catalogue pick: ${pk.roles.join(", ").toLowerCase()})` : m.legacy ? (m.launch ? "  (served at launch, so buyers ask for it; legacy: the catalogue picks are newer)" : "  (legacy: a newer model serves this machine better)") : m.launch ? "  (served at launch)" : "";
        return `${m.label}  ${m.id}  ${paramsLabel(m)}, ${b.quantization}, about ${b.downloadGiB} GB${tight.includes(m) ? `  (tight: needs ${b.needGiB} GB for its full context, so it runs with a shorter one)` : ""}${mark}${badges}${lic}`;
      };
      const bigger = CATALOG.filter((m) => !ranked.includes(m) && !(hw.phone && !forPhones(m))).length;
      if (bigger) ui.say(`    ${bigger} more ${bigger === 1 ? "model needs" : "models need"} a bigger ${hw.phone ? "phone" : "machine"} or another engine: cusp-node models catalog lists them all`);
      cuspModel = await ui.choose(`Model to serve (${Math.floor(hw.modelMemoryMiB / 1024)} GB available for a model)`, ranked.map((m) => ({ label: label(m), value: m })), ranked.indexOf(def));
    }
    if (!engine) {
      if (!(await ensureOllama())) return res;
      engine = { engine: "ollama", url: OLLAMA_URL, version: null, models: [] };
    }
    const build = cuspModel.ollama!;
    const want = importName ?? localPick?.name ?? build.pull;
    if (fileImport) {
      if (!ollama.create) throw new Error("this build cannot import a model file into Ollama");
      ui.say(`    importing ${fileImport.path} into Ollama as ${importName} (a copy into Ollama's store; no download, nothing loaded) …`);
      if (!(await ollama.create(importName!, fileImport.path!))) {
        ui.warn(`ollama create failed for ${fileImport.path}. Check that Ollama can read it, or serve it with llama-server and pass --engine-url.`);
        return res;
      }
    }
    const pulled = fileImport ? [want] : engine.models.length ? engine.models : ((await deps.engines()).find((e) => e.engine === "ollama" && e.url === engine!.url)?.models ?? []);
    if (localPick && !opts.dryRun && !pulled.some((t) => t.toLowerCase() === want.toLowerCase())) {
      ui.warn(`Ollama does not list ${want}. Check \`ollama list\` and run quickstart again.`);
      return res;
    }
    if (fileImport) ui.ok(`${want} is ready in Ollama: no download`);
    else if (localPick || pulled.some((t) => t.toLowerCase() === build.pull.toLowerCase() || t.toLowerCase() === `${build.pull.toLowerCase()}:latest`)) {
      ui.ok(`${want} is already on this machine: no download`);
    } else {
      if (!(await ui.confirm(`Download ${cuspModel.label} (${build.pull}, about ${build.downloadGiB} GB)? It is the exact build the catalogue pins.`, true))) {
        ui.warn(`Pull it later with \`ollama pull ${build.pull}\` and run quickstart again.`);
        return res;
      }
      downloaded = true;
      if (opts.dryRun) {
        await ollama.pull(build.pull, engine.url); // the dry-run deps only record it
        ui.ok(`would pull ${build.pull} (about ${build.downloadGiB} GB)`);
      } else {
        ui.say(`    pulling ${build.pull} …`);
        await ollama.pull(build.pull, engine.url);
        ui.ok(`${build.pull} is ready`);
      }
    }
    res.engine = { engine: "ollama", url: engine.url, model: want };
  } else if (published) {
    res.engine = { engine: published.engine.kind, url: published.engine.url, model: published.entry.engineModel };
  } else {
    res.engine = { engine: engine!.engine, url: engine!.url, model: localPick?.name ?? engine!.models[0] ?? "" };
  }
  res.model = { id: published?.entry.id ?? cuspModel?.id ?? null, fromMachine: !downloaded, ...(published ? { community: true } : {}), ...(downloaded && cuspModel?.ollama ? { downloadGiB: cuspModel.ollama.downloadGiB } : {}) };
  if (fileImport) res.engine.model = importName!;

  ui.step("3/6 Node keys and models (cusp-node init)");
  const before = identity(home);
  const initArgs = published ? [] : ["init", "--engine-url", res.engine.url, "--engine", engineKind(res.engine.engine as FoundEngine["engine"])];
  if (opts.gateway) initArgs.push("--api", httpBase(opts.gateway));
  if (opts.provider) initArgs.push("--provider", opts.provider);
  if (published) {
    /* `init --community` serves it by name */
  } else if (fileImport && cuspModel) initArgs.push("--map", `${importName}=${cuspModel.id}@${cuspModel.ollama!.manifestRoot}`);
  else if (localPick && cuspModel && !(localPick.source === "ollama" && localPick.exact)) {
    // Name the build explicitly: the same quantization as the catalogue's GGUF build, or its full-precision vLLM repo.
    const root = localPick.source === "vllm" || localPick.source === "sglang" ? cuspModel.vllm?.manifestRoot : cuspModel.ollama?.manifestRoot;
    initArgs.push("--map", `${localPick.name}=${cuspModel.id}${root ? `@${root}` : ""}`);
  } else if (!localPick && !ollamaPath && cuspModel && res.engine.model) initArgs.push("--map", `${res.engine.model}=${cuspModel.id}`);
  if (before.configured) initArgs.push("--force");
  const initCode = published ? await initWith(published, cli, initArgs) : await cli.attached(initArgs);
  if (initCode !== 0) {
    ui.warn(`cusp-node init exited with ${initCode}. Fix what it reported and run quickstart again; keys in ${home} are kept.`);
    res.code = initCode;
    return res;
  }
  if (opts.dryRun) {
    ui.ok(`would run: cusp-node ${initArgs.join(" ")}`);
    if (opts.register) ui.ok("would run: cusp-node register (stakes on chain; only because --register was given)");
    else ui.ok("would not register: staking runs only with --register, after the owner says yes");
    if (opts.register) res.planned!.push("cusp-node register");
    ui.ok(opts.service ? "would install the login service and start the node" : "would start the node in the foreground");
    res.planned!.push(opts.service ? "cusp-node service install (installs the login service and starts the node)" : "cusp-node start");
    ui.say("");
    ui.say("  Dry run: nothing was installed, downloaded, registered or started.");
    res.code = 0;
    return res;
  }
  const id = identity(home);
  res.signer = id.signer ?? undefined;
  res.provider = id.provider ?? undefined;
  res.gateway = opts.gateway ? httpBase(opts.gateway) : (id.api ?? undefined);
  ui.ok(`serving ${id.models.join(", ") || "no catalogue model"}`);
  ui.ok(`keys are in ${home}. Back them up with \`cusp-node backup\` or the desktop app: losing the provider wallet loses its stake and earnings.`);

  ui.step("4/6 Register on Solana (optional now)");
  ui.say(published ? "    A model published under your own name needs no admission: once registered and priced, buyers can ask for it." : "    Unregistered nodes connect and get admission canaries, so you can see results before staking.");
  ui.say("    Registering stakes 10 USDC and posts your prices on the CUSP program; then buyers' traffic is routed.");
  ui.say("    These coins have no money value: the Provider page at https://cusp.fi/app/provider sends you some. Never use SOL or USDC you paid for.");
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
    if (view!.status === "unregistered" && res.provider) {
      const url = dashboardUrl({ api: res.gateway, provider: res.provider }, res.signer);
      ui.say("  Not earning yet: this provider is not registered, so buyers' requests are not routed to it.");
      ui.say(`  Next steps (fund the wallet, stake, set prices): ${url ?? `cusp-node register --stake 10 --price-in ${defaultPrice(res.model?.id).in} --price-out ${defaultPrice(res.model?.id).out}`}`);
    }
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
  const ui = terminalUi({ yes: opts.yes || !!opts.json, stderr: !!opts.json });
  try {
    const r = await quickstart(opts, { ui, fetch, cli: nodeCli(), home: cuspHome(), detect: () => detectHardware(), engines: () => findEngines() });
    if (opts.json) process.stdout.write(JSON.stringify(r) + "\n");
    return r.code;
  } finally {
    ui.close();
  }
}
