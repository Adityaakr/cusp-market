/**
 * `cusp-node models`: the models on this machine, one model file or folder checked, or one added to a running node.
 *
 *   models list [--json]                 models already on this machine, servable or not (read-only)
 *   models inspect <path> [--json]       what a GGUF file or model folder is, from its header or config.json (read-only)
 *   models add <path> [--dry-run]        serve a GGUF file from this node: import it into the node's Ollama, then
 *                                        re-run init with the same engine, wallet and earlier --map choices
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { NodeConfig } from "../../src/config";
import { findEngines } from "./engines";
import { detectHardware, type Hardware } from "./hardware";
import { detectLocalModels } from "./local-models";
import { inspectModelPath, ModelPathError, type PathModel } from "./model-path";
import { CATALOG } from "./models";
import type { NodeCli } from "./nodecli";

export const MODELS_HELP = `cusp-node models: models on this machine (nothing is started or loaded)

  models list [--json]              models already on this machine: Ollama, LM Studio, the Hugging Face cache,
                                    ~/models and running engines, each matched to the catalogue or not
  models inspect <path> [--json]    a GGUF file or a model folder: format, family, size, quantization, and whether
                                    the catalogue lists that build (~ is expanded)
  models add <path> [--dry-run]     serve a GGUF file from this node: imports it into the node's Ollama (no download)
                                    and re-runs init with the same engine, wallet and earlier --map choices
`;

export interface ModelsDeps {
  home: string;
  cli: NodeCli;
  detect?: () => Promise<Hardware>;
  /** `ollama create` from a GGUF file. */
  create?: (name: string, path: string) => Promise<boolean>;
  out?: (s: string) => void;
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
    `  catalogue     ${pm.model ? pm.model.id : "not in the catalogue yet"}`,
    `  ${pm.servable ? "servable " : "not servable"}  ${pm.note}`,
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

export async function modelsMain(argv: string[], d: ModelsDeps): Promise<number> {
  const out = d.out ?? ((s: string) => console.log(s));
  const json = argv.includes("--json");
  const dry = argv.includes("--dry-run");
  const [sub, ...rest] = argv.filter((a) => a !== "--json" && a !== "--dry-run");
  const hw = await (d.detect ?? (() => detectHardware()))().catch(() => null);
  if (!sub || sub === "help" || sub === "--help") {
    out(MODELS_HELP);
    return sub ? 0 : 2;
  }
  if (sub === "list") {
    const local = await detectLocalModels({ engines: await findEngines(), hardware: hw });
    if (json) out(JSON.stringify(local));
    else if (!local.length) out("no models found on this machine");
    else for (const m of local) out(`${m.servable ? "ready" : "no   "}  ${m.name}${m.sizeGiB ? ` (${m.sizeGiB} GB)` : ""}: ${m.note}`);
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
    if (code === 0) out(`added ${name} as ${cat.id}. Restart the node to announce it: \`cusp-node service stop && cusp-node service start\`, or stop and rerun \`cusp-node start\`.`);
    return code;
  }
  out(MODELS_HELP);
  return 2;
}
