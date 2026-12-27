/**
 * `cusp-node models`: the models providers can serve, the models on this machine, one model file or folder checked, or
 * one added to a running node.
 *
 *   models catalog [filters] [--json]    what this machine can serve, best first (catalog-cmd.ts, catalog-view.ts)
 *   models info <model> [--json]         one catalogue model in full
 *   models list [--json]                 models already on this machine, servable or not (read-only)
 *   models inspect <path> [--json]       what a GGUF file or model folder is, from its header or config.json (read-only)
 *   models add <path> [--dry-run]        serve a GGUF file from this node: import it into the node's Ollama, then
 *                                        re-run init with the same engine, wallet and earlier --map choices
 *   models publish <path|name>           serve any model on this machine under the provider's own name (publish.ts)
 *   models unpublish <handle/model>      stop serving one
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { communityServed, withCommunity } from "../../src/community";
import { writeConfig, type NodeConfig } from "../../src/config";
import { dashboardUrl } from "../../src/dashboard";
import { nodeHome } from "../../src/home";
import { appliedLine, applyConfig } from "../../src/reload";
import { findEngines, type Fetch, type FoundEngine } from "./engines";
import { detectHardware, type Hardware } from "./hardware";
import { detectLocalModels, shellWord } from "./local-models";
import { catalogMain, fetchInsights, infoMain, type Term } from "./catalog-cmd";
import { inspectModelPath, ModelPathError, type PathModel } from "./model-path";
import { CATALOG } from "./models";
import { gatewayFromEnv, readIdentity, type NodeCli } from "./nodecli";
import { findLocal, initWith, ollamaReady, prepare, PublishError, type PublishDeps, type PublishOptions } from "./publish";
import type { Ui } from "./ui";

export const MODELS_HELP = `cusp-node models: models providers can serve, and models on this machine

  models catalog [--json]           what to serve on this machine (one model per role, with the command), then the
                                    models that fit: size, download, tok/s and what each is good for
    --all  --wide                   also the models that do not fit; every column and note
    --fits [yes|tight|no] --tier <t> --engine <e> --search <text>
                                    filters; --accelerator <apple|nvidia|amd|cpu> --memory <GB> grades another machine
  models info <model>               one model in full: fit here and why, speed, every score and its source, engines
                                    and minimum versions, licence, notes and the command to serve it
  models list [--json]              models already on this machine: Ollama, LM Studio, the Hugging Face cache,
                                    ~/models and running engines, each matched to the catalogue or not
  models inspect <path> [--json]    a GGUF file or a model folder: format, family, size, quantization, and whether
                                    the catalogue lists that build (~ is expanded)
  models add <path> [--dry-run]     serve a GGUF file from this node: imports it into the node's Ollama (no download)
                                    and re-runs init with the same engine, wallet and earlier --map choices
  models publish <path|name>        serve any model that runs here, however slowly, under your own name. It hashes the
                                    file, loads the model, times a real answer and adds it to this node
    --as <handle>/<model>           the name buyers ask for (asked for, or made from the file name)
    --price-in N --price-out N      USDC per 1M tokens: also posts the offer on chain, when this node holds the wallet
    --title TEXT  --base REPO       shown to buyers: a readable name, and the model it was made from
    --context N                     context length (default: what fits beside the weights)
    --file PATH                     the weights, when a running server does not say where they are
    --yes  --dry-run                take every default; or only show what the model is
  models unpublish <handle>/<model> stop serving it, and close its offer when this node holds the wallet

catalog, info, list, inspect and --dry-run start and load nothing.
`;

export interface ModelsDeps {
  home: string;
  cli: NodeCli;
  detect?: () => Promise<Hardware>;
  /** `ollama create` from a GGUF file. */
  create?: (name: string, path: string) => Promise<boolean>;
  out?: (s: string) => void;
  /** Width and colour for catalog and info (default: the terminal's, or 100 columns of plain text when piped). */
  term?: Term;
  ui?: Ui;
  fetch?: Fetch;
  engines?: () => Promise<FoundEngine[]>;
  /** Overrides for publish.ts, for tests. */
  publish?: Partial<PublishDeps>;
}

function readConfig(home: string): NodeConfig | null {
  try {
    return JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as NodeConfig;
  } catch {
    return null;
  }
}

export function describe(pm: PathModel): string {
  const m = pm.meta;
  return [
    `${pm.path}`,
    `  format        ${pm.format.toUpperCase()}${m.architecture ? ` (${m.architecture})` : ""}`,
    `  model         ${m.name ?? pm.name}${m.sizeLabel ? ` ${m.sizeLabel}` : ""}${m.parameters ? `, ${(m.parameters / 1e9).toFixed(1)}B parameters` : ""}`,
    `  quantization  ${pm.quantization ?? "unknown"}`,
    `  size          ${pm.sizeGiB ?? "?"} GB${pm.fits === false ? " (more than this machine's memory for a model)" : ""}`,
    `  catalogue     ${pm.model ? pm.model.id : "not a catalogue model"}`,
    `  serve it      ${pm.servable ? "as the catalogue model" : pm.publishable ? "under your own name" : "not possible"}: ${pm.note}`,
  ].join("\n");
}

/** The init arguments that keep a node's engine, wallet and operator --map choices, plus one more mapping. */
export function reinitArgs(cfg: NodeConfig, home: string, map: string): string[] {
  const args = ["init", "--force", "--engine-url", cfg.engine.url, "--engine", cfg.engine.kind, "--api", cfg.api];
  if (!cfg.authorityKeyPath) args.push("--provider", cfg.provider);
  else if (cfg.authorityKeyPath !== join(home, "authority.json")) args.push("--authority", cfg.authorityKeyPath);
  for (const m of cfg.models) if (m.source === "operator") args.push("--map", `${m.engineModel}=${m.id}@${m.manifestRoot}`);
  args.push("--map", map);
  return args;
}

export function parsePublishArgs(argv: string[]): PublishOptions & { yes: boolean; priceIn?: string; priceOut?: string } {
  const o: PublishOptions & { yes: boolean; priceIn?: string; priceOut?: string } = { target: "", yes: false };
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new PublishError(`${a} needs a value`);
      return v;
    };
    if (a === "--yes" || a === "-y") o.yes = true;
    else if (a === "--as") o.as = val();
    else if (a === "--title") o.title = val();
    else if (a === "--base") o.base = val();
    else if (a === "--file") o.file = val();
    else if (a === "--price-in") o.priceIn = val();
    else if (a === "--price-out") o.priceOut = val();
    else if (a === "--context") {
      o.context = Number(val());
      if (!Number.isInteger(o.context) || o.context < 256) throw new PublishError("--context must be a whole number of tokens, 256 or more");
    } else if (a.startsWith("--")) throw new PublishError(`unknown option ${a} (see cusp-node models)`);
    else words.push(a);
  }
  o.target = words.join(" ");
  if (!o.target) throw new PublishError("usage: cusp-node models publish <path to a model file or folder, or the name of a model on this machine>");
  for (const p of [o.priceIn, o.priceOut]) if (p !== undefined && !/^\d+(\.\d{1,6})?$/.test(p)) throw new PublishError(`a price is USDC per 1M tokens, for example 0.05; got ${p}`);
  if (!o.priceIn !== !o.priceOut) throw new PublishError("give both --price-in and --price-out");
  return o;
}

async function publishMain(argv: string[], d: ModelsDeps, hw: Hardware | null, f: { json: boolean; dry: boolean }): Promise<number> {
  const print = d.out ?? ((s: string) => console.log(s));
  const cfg = readConfig(d.home);
  const id = readIdentity(d.home);
  const fetchFn = d.fetch ?? fetch;
  let ui = d.ui;
  try {
    const o = parsePublishArgs(argv);
    ui ??= (await import("./ui")).terminalUi({ yes: o.yes || f.json, stderr: f.json });
    const say = ui;
    const engines = d.engines ?? (() => findEngines());
    const deps: PublishDeps = {
      ui,
      fetch: fetchFn,
      hw,
      api: gatewayFromEnv() ?? cfg?.api ?? "https://api.cusp.fi",
      provider: cfg?.provider ?? null,
      nodeEngine: cfg ? { kind: cfg.engine.kind, url: cfg.engine.url } : null,
      handle: cfg?.models.find((m) => m.source === "community")?.id.split("/")[0] ?? null,
      engines,
      local: (e) => detectLocalModels({ fetch: fetchFn, engines: e, hardware: hw }),
      ensureOllama: () => ollamaReady(join(d.home, "logs"), fetchFn),
      ...d.publish,
    };
    if (f.dry) {
      const pm = await inspectModelPath(o.target, hw).catch(() => null);
      if (pm) print(describe(pm));
      else print(findLocal(o.target, await deps.local(await engines())).note);
      print("would hash the weights, load the model, time a real answer, and add it to this node. Nothing was changed.");
      return 0;
    }
    const p = await prepare(o, deps);
    if (cfg) {
      const home = nodeHome(d.home);
      writeConfig(home.config, withCommunity(cfg, communityServed(p.entry)));
      if (cfg.capacity > 1) say.ok(`this node now takes one request at a time, so the machine stays usable (it took ${cfg.capacity}); cusp-node bench --apply measures how many fit`);
      say.ok(appliedLine(await applyConfig(home)) ?? "the node is not running: start it with cusp-node start");
    } else {
      const code = await initWith(p, d.cli);
      if (code !== 0) return code;
    }
    say.ok(`${p.entry.id} is on this node`);
    const now = readConfig(d.home);
    const watchOnly = !now?.authorityKeyPath;
    let { priceIn, priceOut } = o;
    if (cfg && !watchOnly && !priceIn && ui.interactive && (await ui.confirm("Post its price on chain now? Buyers can use it once it has one", true))) {
      priceIn = await ui.ask("USDC per 1M input tokens", "0.05");
      priceOut = await ui.ask("USDC per 1M output tokens", "0.20");
    }
    const prices = `--price-in ${priceIn ?? "0.05"} --price-out ${priceOut ?? "0.20"}`;
    let offered = false;
    if (cfg && !watchOnly && priceIn && priceOut) offered = (await d.cli.attached(["offer", "--model", p.entry.id, "--price-in", priceIn, "--price-out", priceOut])) === 0;
    if (f.json) print(JSON.stringify({ ...p.entry, path: undefined, offered }));
    if (offered) return 0;
    const signer = id.signer ?? readIdentity(d.home).signer;
    const url = now && signer ? dashboardUrl(now, signer) : null;
    if (watchOnly && url) say.say(`  Next: set its price with your wallet: ${url}`);
    else say.say(`  Next, its price: cusp-node offer --model ${p.entry.id} ${prices}\n  A provider that has not registered yet stakes and prices in one step: cusp-node register --stake 10 ${prices}`);
    return priceIn && !watchOnly && cfg ? 1 : 0;
  } catch (e) {
    if (!(e instanceof PublishError)) throw e;
    if (f.json) print(JSON.stringify({ error: e.message }));
    else if (ui) ui.warn(e.message);
    else print(e.message);
    return 1;
  } finally {
    if (!d.ui) ui?.close();
  }
}

async function unpublishMain(id: string, d: ModelsDeps): Promise<number> {
  const out = d.out ?? ((s: string) => console.log(s));
  const cfg = readConfig(d.home);
  const mine = cfg?.models.filter((m) => m.source === "community") ?? [];
  const m = mine.find((x) => x.id === id);
  if (!cfg || !m) {
    out(mine.length ? `this node publishes ${mine.map((x) => x.id).join(", ")}; name one of them` : "this node publishes no community model");
    return 1;
  }
  if (cfg.models.length === 1) {
    out(`${id} is the only model this node serves: stop the node instead (cusp-node service stop, or Ctrl-C)`);
    return 1;
  }
  // The offer first: closing it needs the model in the config.
  if (cfg.authorityKeyPath && (await d.cli.attached(["offer", "--model", id, "--close"])) !== 0) out("its offer was not closed; close it on the dashboard, or run this again");
  if (!cfg.authorityKeyPath) out("if it has a price on chain, close that offer with your wallet: https://cusp.fi/app/provider/nodes#prices");
  const home = nodeHome(d.home);
  writeConfig(home.config, { ...cfg, models: cfg.models.filter((x) => x !== m) });
  out(appliedLine(await applyConfig(home)) ?? "the node is not running");
  out(`${id} is no longer served. Its copy in the engine is still there${cfg.engine.kind === "ollama" ? `: ollama rm ${shellWord(m.engineModel)}` : ""}`);
  return 0;
}

export async function modelsMain(argv: string[], d: ModelsDeps): Promise<number> {
  const out = d.out ?? ((s: string) => console.log(s));
  const json = argv.includes("--json");
  const dry = argv.includes("--dry-run");
  const [sub, ...rest] = argv.filter((a) => a !== "--json" && a !== "--dry-run");
  const hw = await (d.detect ?? (() => detectHardware()))().catch(() => null);
  if (sub === "catalog" || sub === "catalogue" || sub === "info") {
    const api = gatewayFromEnv() ?? readConfig(d.home)?.api ?? "https://api.cusp.fi";
    // A terminal gets its own width and colour; a pipe gets plain text, COLUMNS wide (default 100).
    const tty = !d.out && !!process.stdout.isTTY;
    const term: Term = d.term ?? { columns: (tty ? process.stdout.columns : Number(process.env.COLUMNS)) || 100, color: tty && !process.env.NO_COLOR };
    const insights = () => fetchInsights(api, d.fetch ?? fetch);
    return sub === "info" ? infoMain(rest, hw, out, json, insights, term) : catalogMain(rest, hw, out, json, insights, term);
  }
  if (sub === "publish") return publishMain(rest, d, hw, { json, dry });
  if (sub === "unpublish") return unpublishMain(rest.join(" "), d);
  if (!sub || sub === "help" || sub === "--help") {
    out(MODELS_HELP);
    return sub ? 0 : 2;
  }
  if (sub === "list") {
    const local = await detectLocalModels({ engines: await findEngines(), hardware: hw });
    if (json) out(JSON.stringify(local));
    else if (!local.length) out("no models found on this machine");
    else for (const m of local) out(`${m.servable ? "ready  " : m.publishable ? "publish" : "no     "}  ${m.name}${m.sizeGiB ? ` (${m.sizeGiB} GB)` : ""}: ${m.note}`);
    return 0;
  }
  if (sub === "inspect" || sub === "add") {
    const path = rest.join(" ");
    if (!path) {
      out(`usage: cusp-node models ${sub} <path to a .gguf file or model folder>`);
      return 2;
    }
    if (/^https?:\/\//i.test(path)) {
      out(`${path} is a server, not a file: run \`cusp-node quickstart --engine-url ${path}\` (or \`cusp-node init --force --engine-url ${path}\`) to serve from it`);
      return 2;
    }
    let pm: PathModel;
    try {
      pm = await inspectModelPath(path, hw);
    } catch (e) {
      if (!(e instanceof ModelPathError)) throw e;
      if (json) out(JSON.stringify({ error: e.message }));
      else out(e.message);
      return 1;
    }
    if (sub === "inspect") {
      out(json ? JSON.stringify(pm) : describe(pm));
      return 0;
    }
    out(describe(pm));
    // Not a catalogue build: the note above says how to publish it.
    if (!pm.servable) return 1;
    const cfg = readConfig(d.home);
    if (!cfg) {
      out(`no node in ${d.home} yet: run \`cusp-node quickstart --model-path ${pm.path}\``);
      return 1;
    }
    if (cfg.engine.kind !== "ollama") {
      out(`this node serves from ${cfg.engine.kind} at ${cfg.engine.url}: load ${pm.path} there, then run \`cusp-node init --force --engine-url ${cfg.engine.url}\` with --map <its model name>=${pm.model!.id}`);
      return 1;
    }
    const cat = CATALOG.find((m) => m.id === pm.model!.id)!;
    const name = `cusp-${cat.id.split("/")[1]}-${(pm.quantization ?? "gguf").toLowerCase()}`;
    const args = reinitArgs(cfg, d.home, `${name}=${cat.id}@${cat.ollama!.manifestRoot}`);
    if (dry) {
      out(`would run: ollama create ${name} (from ${pm.path})\nwould run: cusp-node ${args.join(" ")}`);
      return 0;
    }
    if (!d.create || !(await d.create(name, pm.path!))) {
      out(`ollama create failed for ${pm.path}`);
      return 1;
    }
    const code = await d.cli.attached(args);
    if (code === 0) out(`added ${name} as ${cat.id}. A running node announces it without a restart (see the line above); register its price with \`cusp-node offer\`.`);
    return code;
  }
  out(MODELS_HELP);
  return 2;
}
