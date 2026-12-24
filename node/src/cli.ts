/**
 * `cusp-node`: run a CUSP provider node in front of a local inference engine.
 *
 *   cusp-node init     generate keys, detect the engine and its models, map them to CUSP models, estimate capacity
 *   cusp-node start    connect to the gateway and serve requests (Ctrl-C to stop)
 *   cusp-node status   connection, models, in-flight requests, today's requests and earnings
 *   cusp-node earnings leg-2 vouchers received from the gateway
 */
import { existsSync, readFileSync } from "node:fs";

import { parseArgs, type Args } from "./args";
import { estimateCapacity } from "./capacity";
import { fetchCatalogue, matchModels, verifyWeights, type CatalogueModel } from "./catalog";
import { readConfig, writeConfig, type NodeConfig } from "./config";
import { probeEngine } from "./engines/adapters";
import { DEFAULT_ENGINE_URLS, ENGINE_KINDS, type EngineKind, type EngineProbe } from "./engines/types";
import { detectHardware } from "./hardware";
import { nodeHome, type NodeHome } from "./home";
import { loadOrCreateKey, readKeyFile } from "./keys";
import { runNode } from "./runner";
import { pidAlive, readState, type RuntimeState } from "./state";
import { NODE_VERSION } from "./version";
import { VoucherStore } from "./vouchers";

export const DEFAULT_API = process.env.CUSP_API || "https://cusp-api.08quant.workers.dev";
export const DEFAULT_STATUS_PORT = 7470;

const HELP = `cusp-node ${NODE_VERSION}: run a CUSP provider node (devnet)

Usage: cusp-node <command> [options]

Commands
  init        Generate keys, detect the local engine and its models, map them to CUSP models
  start       Connect to the gateway and serve requests
  status      Show connection, models, in-flight requests, today's requests and earnings
  earnings    Show leg-2 vouchers received from the gateway
  version     Print the version

Common options
  --home DIR          Node directory (default ~/.cusp/node, or $CUSP_NODE_HOME)
  --json              Machine-readable output (status, earnings)

init options
  --api URL           Gateway base URL (default ${DEFAULT_API}, or $CUSP_API)
  --engine-url URL    Engine base URL (default: probe Ollama :11434, llama.cpp :8080, vLLM :8000, SGLang :30000, LM Studio :1234)
  --engine KIND       ${ENGINE_KINDS.join(" | ")}
  --provider PUBKEY   Provider authority (your wallet); default: generate authority.json in the node directory
  --authority PATH    Use this Solana keypair file as the provider authority
  --map A=B           Map engine model A to CUSP model B (B = <id>, <id>@<manifestRoot>, or hf:<repo>[:<file>]); repeatable
  --capacity N        Requests served at once (default: the engine's parallel slots, or an estimate)
  --status-port N     Local status server on 127.0.0.1 (default ${DEFAULT_STATUS_PORT}; 0 disables)
  --verify-weights    Hash each local weights file and check it against the pinned manifest
  --catalogue FILE    Read the model catalogue from a file instead of <api>/v1/models
  --force             Overwrite an existing config (keys are always kept)
`;

const say = (s = ""): void => void process.stdout.write(s + "\n");
const fmtUsdc = (micro: string | bigint) => {
  const m = BigInt(micro);
  const neg = m < 0n;
  const a = neg ? -m : m;
  return `${neg ? "-" : ""}${a / 1_000_000n}.${(a % 1_000_000n).toString().padStart(6, "0")}`;
};

async function detectEngine(args: Args): Promise<EngineProbe> {
  const kind = args.get("engine") as EngineKind | undefined;
  if (kind && !ENGINE_KINDS.includes(kind)) throw new Error(`--engine must be one of ${ENGINE_KINDS.join(", ")}`);
  const url = args.get("engine-url");
  if (url) {
    const p = await probeEngine(url, kind);
    if (!p) throw new Error(`no ${kind ?? "OpenAI-compatible"} engine answers at ${url}`);
    return p;
  }
  for (const d of DEFAULT_ENGINE_URLS) {
    if (kind && d.kind !== kind && !(kind === "mlx" && d.kind === "llama.cpp")) continue;
    const p = await probeEngine(d.url, kind);
    if (p) return p;
  }
  throw new Error("no local engine found. Start one (for example `ollama serve`, or `llama-server -m model.gguf --jinja`), or pass --engine-url");
}

async function cmdInit(args: Args, home: NodeHome): Promise<void> {
  if (existsSync(home.config) && !args.has("force")) throw new Error(`${home.config} exists; pass --force to redo it (keys are kept)`);
  const api = (args.get("api") ?? DEFAULT_API).replace(/\/+$/, "");
  const hw = detectHardware();
  say(`machine      ${hw.cpu}, ${Math.round(hw.ramGb)} GB RAM${hw.gpus.length ? `, ${hw.gpus.map((g) => `${g.name} ${Math.round(g.vramGb)} GB`).join(", ")}` : ""}`);
  say(`gpu class    ${hw.gpuClass ?? "unknown"}`);

  const rk = loadOrCreateKey(home.receiptKey);
  say(`receipt key  ${rk.key.publicKey} (${rk.created ? "new" : "kept"}, ${home.receiptKey})`);
  let provider: string;
  let authorityKeyPath: string | null = null;
  if (args.get("provider")) {
    provider = args.get("provider")!;
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(provider)) throw new Error("--provider must be a base58 public key");
  } else {
    authorityKeyPath = args.get("authority") ?? home.authority;
    const a = args.get("authority") ? { key: readKeyFile(authorityKeyPath), created: false } : loadOrCreateKey(authorityKeyPath);
    provider = a.key.publicKey;
    say(`provider     ${provider} (${a.created ? "new wallet" : "kept"}, ${authorityKeyPath}; back this file up)`);
  }
  if (args.get("provider")) say(`provider     ${provider} (your wallet; keep its key off this machine)`);

  const probe = await detectEngine(args);
  say(`engine       ${probe.kind} ${probe.version ?? ""} at ${probe.url}, ${probe.models.length} model(s)`);

  let catalogue: CatalogueModel[];
  const file = args.get("catalogue");
  if (file) catalogue = JSON.parse(readFileSync(file, "utf8")) as CatalogueModel[];
  else catalogue = await fetchCatalogue(api);
  const maps: Record<string, string> = {};
  for (const m of args.all("map")) {
    const i = m.indexOf("=");
    if (i <= 0) throw new Error(`--map ${m}: expected <engine-model>=<target>`);
    maps[m.slice(0, i)] = m.slice(i + 1);
  }
  const matches = await matchModels(probe, { catalogue, maps });
  for (const r of matches) say(`  ${r.model ? "✓" : "·"} ${r.engineModel}${r.model ? ` → ${r.model.id} ${r.model.quantization} (manifest ${r.model.manifestRoot.slice(0, 12)}…)` : ""}: ${r.reason}`);
  const models = matches.flatMap((r) => (r.model ? [r.model] : []));
  if (!models.length) throw new Error("no local model maps to a CUSP model; see the lines above, then use --map");

  if (args.has("verify-weights")) {
    for (const m of models) {
      const path = probe.models.find((x) => x.name === m.engineModel)?.path;
      if (!path || !existsSync(path)) {
        say(`  weights ${m.id}: the engine does not expose a local file path; skipped`);
        continue;
      }
      say(`  weights ${m.id}: hashing ${path} …`);
      const v = await verifyWeights(m, path);
      if (!v.ok) throw new Error(`${path} does not match the pinned manifest: sha256 ${v.actual}, expected ${v.expected}`);
      m.weightsChecked = { path, sha256: v.actual, at: new Date().toISOString() };
      say(`  weights ${m.id}: sha256 ${v.actual.slice(0, 16)}… matches ${m.repo}@${m.commit?.slice(0, 8)} ${m.file}`);
    }
  }

  const est = estimateCapacity(probe, hw);
  const capacity = args.num("capacity") ?? est.capacity;
  say(`capacity     ${capacity} at once (${args.has("capacity") ? "set by --capacity" : est.why})`);

  const cfg: NodeConfig = {
    v: 1,
    api,
    provider,
    authorityKeyPath,
    receiptKeyPath: home.receiptKey,
    engine: { kind: probe.kind, url: probe.url, version: probe.version },
    gpuClass: hw.gpuClass,
    capacity,
    models,
    statusPort: args.num("status-port") ?? DEFAULT_STATUS_PORT,
    rpc: null,
    createdAt: new Date().toISOString(),
  };
  writeConfig(home.config, cfg);
  say(`\nwrote ${home.config}\nnext: cusp-node start`);
}

async function cmdStart(args: Args, home: NodeHome): Promise<void> {
  const cfg = readConfig(home.config);
  if (args.get("api")) cfg.api = args.get("api")!.replace(/\/+$/, "");
  const prev = readState(home.state);
  if (prev && prev.link.phase !== "stopped" && prev.pid !== process.pid && pidAlive(prev.pid)) throw new Error(`a node is already running from ${home.dir} (pid ${prev.pid})`);
  const key = readKeyFile(cfg.receiptKeyPath);
  const log = (s: string) => say(`${new Date().toISOString()} ${s}`);
  log(`cusp-node ${NODE_VERSION}: ${cfg.models.map((m) => `${m.id} (${m.quantization})`).join(", ")} via ${cfg.engine.kind} at ${cfg.engine.url}, capacity ${cfg.capacity}`);
  const node = runNode({
    config: cfg,
    receiptKey: key,
    home,
    log,
    onEvent: (e) => log(`${e.ok ? "served" : "failed"} ${e.id} ${e.model} ${e.ok ? `${e.promptTokens}+${e.completionTokens} tokens, ttft ${Math.round(e.ttftMs)} ms, ${Math.round(e.latencyMs)} ms` : e.code}`),
  });
  if (cfg.statusPort) log(`local status at http://127.0.0.1:${cfg.statusPort}/status`);
  await new Promise<void>((resolve) => {
    const bye = (sig: string) => {
      log(`${sig}: stopping`);
      void node.stop().then(resolve);
    };
    process.once("SIGINT", () => bye("SIGINT"));
    process.once("SIGTERM", () => bye("SIGTERM"));
  });
}

async function liveState(home: NodeHome, cfg: NodeConfig | null): Promise<RuntimeState | null> {
  if (cfg?.statusPort) {
    try {
      const r = await fetch(`http://127.0.0.1:${cfg.statusPort}/status`, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return (await r.json()) as RuntimeState;
    } catch {
      /* not running, or the status port is off */
    }
  }
  const s = readState(home.state);
  return s && pidAlive(s.pid) ? s : s ? { ...s, link: { ...s.link, phase: "stopped" } } : null;
}

async function cmdStatus(args: Args, home: NodeHome): Promise<void> {
  const cfg = existsSync(home.config) ? readConfig(home.config) : null;
  const s = await liveState(home, cfg);
  if (args.has("json")) return say(JSON.stringify({ config: cfg ? { api: cfg.api, provider: cfg.provider, engine: cfg.engine, models: cfg.models.map((m) => m.id) } : null, state: s }, null, 2));
  if (!cfg) return say(`not set up: run \`cusp-node init\` (looked in ${home.dir})`);
  const running = !!s && s.link.phase !== "stopped";
  say(`node         ${running ? `running (pid ${s!.pid})` : "not running"}`);
  say(`gateway      ${cfg.api}${s ? `: ${s.link.phase}${s.link.status ? `, provider status ${s.link.status}` : ""}` : ""}`);
  if (s?.link.lastClose && s.link.phase !== "connected") say(`last close   ${s.link.lastClose.code} ${s.link.lastClose.reason}`);
  say(`provider     ${cfg.provider}`);
  say(`receipt key  ${s?.signer ?? readKeyFile(cfg.receiptKeyPath).publicKey}`);
  say(`engine       ${cfg.engine.kind} ${cfg.engine.version ?? ""} at ${cfg.engine.url}`);
  for (const m of cfg.models) say(`  model      ${m.id} ${m.quantization} ← ${m.engineModel} (manifest ${m.manifestRoot.slice(0, 12)}…${m.weightsChecked ? ", weights checked" : ""})`);
  if (s) {
    say(`in flight    ${running ? s.inflight : 0} of ${s.capacity}`);
    say(`today        ${s.today.requests} served, ${s.today.failed} failed, ${s.today.promptTokens + s.today.completionTokens} tokens, earned ${fmtUsdc(s.today.earnedMicro)} test USDC`);
    say(`all time     ${s.total.requests} served, earned ${fmtUsdc(s.total.earnedMicro)} test USDC (${fmtUsdc(s.total.unsettledMicro)} not yet settled)`);
  }
}

async function cmdEarnings(args: Args, home: NodeHome): Promise<void> {
  const store = new VoucherStore(existsSync(home.vouchers) ? home.vouchers : null);
  const rows = Object.entries(store.book.channels);
  if (args.has("json")) return say(JSON.stringify({ today: store.earnedToday().toString(), total: store.total().toString(), unsettled: store.unsettled().toString(), channels: store.book.channels }, null, 2));
  if (!rows.length) return say("no vouchers yet: the gateway sends one after each checked response once your provider has a payout channel");
  say(`today ${fmtUsdc(store.earnedToday())} · total ${fmtUsdc(store.total())} · unsettled ${fmtUsdc(store.unsettled())} test USDC`);
  for (const [ch, r] of rows) say(`  ${ch}: cumulative ${fmtUsdc(r.latest.cumulative)}, settled ${fmtUsdc(r.settled)}, last ${new Date(r.receivedAt).toISOString()}`);
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv, ["json", "force", "verify-weights", "help", "yes"]);
  const cmd = args._[0];
  const home = nodeHome(args.get("home") ?? undefined);
  switch (cmd) {
    case "init":
      return cmdInit(args, home);
    case "start":
      return cmdStart(args, home);
    case "status":
      return cmdStatus(args, home);
    case "earnings":
      return cmdEarnings(args, home);
    case "version":
    case "--version":
      return say(NODE_VERSION);
    case undefined:
    case "help":
      return say(HELP);
    default:
      if (args.has("help")) return say(HELP);
      throw new Error(`unknown command ${cmd}; see cusp-node help`);
  }
}

const isMain = (() => {
  const a = process.argv[1] ?? "";
  return a.endsWith("cli.ts") || a.endsWith("cusp-node.mjs") || a.endsWith("cusp-node");
})();
if (isMain) {
  main().catch((e) => {
    process.stderr.write(`cusp-node: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
