/**
 * `cusp-node`: run a CUSP provider node in front of a local inference engine.
 *
 *   cusp-node init     generate keys, detect the engine and its models, map them to CUSP models, estimate capacity
 *   cusp-node start    connect to the gateway and serve requests (Ctrl-C to stop)
 *   cusp-node status   connection, models, in-flight requests, today's requests and earnings
 *   cusp-node earnings leg-2 vouchers received from the gateway
 *   cusp-node settle   settle and distribute them on devnet; withdraw moves the USDC to another wallet
 *   cusp-node checks   admission and canary results, with what to fix
 *   cusp-node login    use an existing Solana wallet as the provider authority
 *
 * `main(argv)` resolves with an exit code and never calls process.exit, so the installer's single-file binary
 * (node/install/src/entry.ts) can wrap it.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs, type Args } from "./args";
import { estimateCapacity } from "./capacity";
import { fetchCatalogue, ggufLabel, matchModels, verifyWeights, type CatalogueModel } from "./catalog";
import { dashboardUrl, nextSteps } from "./dashboard";
import { readConfig, secureApi, writeConfig, type NodeConfig, type ServedModel } from "./config";
import { probeEngine } from "./engines/adapters";
import { syncGateway, syncLine, type GatewaySync } from "./gateway-sync";
import { DEFAULT_ENGINE_URLS, ENGINE_KINDS, type EngineKind, type EngineProbe } from "./engines/types";
import { detectHardware, gpuClassOf, type Hardware } from "./hardware";
import { KNOWN_ARCH, planModel, type Plan } from "./sizing";
import { nodeHome, type NodeHome } from "./home";
import { loadOrCreateKey, readKeyFile } from "./keys";
import { appliedLine, applyConfig, requestRestart, superviseNode } from "./reload";
import { runNode } from "./runner";
import { pidAlive, readState, type RuntimeState } from "./state";
import { NODE_VERSION } from "./version";
import { VoucherStore } from "./vouchers";

export const DEFAULT_API = process.env.CUSP_API || process.env.CUSP_GATEWAY_URL || "https://api.cusp.fi";
export const DEFAULT_STATUS_PORT = 7470;

const HELP = `cusp-node ${NODE_VERSION}: run a CUSP provider node (devnet)

Usage: cusp-node <command> [options]

Commands
  init        Generate keys, detect the local engine and its models, map them to CUSP models
  start       Connect to the gateway and serve requests; changes to the config are taken while it runs
  restart     Restart the running node: requests in flight finish first (a login service is restarted as one)
  status      Show connection, models, in-flight requests, today's requests and earnings
  earnings    Show leg-2 vouchers received from the gateway (--chain: compare with the channel accounts)
  settle      Settle and distribute the latest leg-2 vouchers on devnet (permissionless; you pay the fee)
  withdraw    Send USDC from the provider authority to another wallet (--to PUBKEY [--amount 1.5])
  register    Register this provider on the CUSP program (devnet): stake, this node's receipt key, an offer per model
  offer       Re-price (a new offer version) or --close the offers
  stake       add <USDC> | unstake <USDC> (starts unbonding) | withdraw (after unbonding)
  checks      Admission and canary results from the verifier, with what to fix
  login       Use an existing Solana wallet as the provider authority (--keypair PATH, or --pubkey PUBKEY)
  plan        The memory math for this machine: which model and quantization fit, how many streams, and the
              engine launch command with batching, chunked prefill, prefix caching and FlashAttention on
  bench       Concurrency ramp against the engine: sets advertised capacity from measured throughput and gaps
              (--apply writes it); --spec URL compares a speculative-decoding engine with the plain one
  version     Print the version

Common options
  --home DIR          Node directory (default ~/.cusp/node, or $CUSP_NODE_HOME / $CUSP_HOME)
  --api URL           Gateway base URL (default ${DEFAULT_API}, or $CUSP_API); --gateway is the same
  --json              Machine-readable output (status, earnings, settle, withdraw, checks)

init options
  --engine-url URL    Engine base URL (default: probe Ollama :11434, llama.cpp :8080, vLLM :8000, SGLang :30000, LM Studio :1234);
                      repeat it for replicas of the same engine (one per GPU): requests go to the least busy one
  --engine KIND|URL   ${ENGINE_KINDS.join(" | ")}, or the engine URL
  --provider PUBKEY   Provider authority (your wallet); default: generate authority.json in the node directory
  --authority PATH    Use this Solana keypair file as the provider authority
  --map A=B           Map engine model A to CUSP model B (B = <id>, <id>@<manifestRoot>, or hf:<repo>[:<file>]); repeatable
  --capacity N        Requests served at once (default: the engine's parallel slots, or an estimate)
  --status-port N     Local status server on 127.0.0.1 (default ${DEFAULT_STATUS_PORT}; 0 disables)
  --expect REPO       Do not wait for the engine: it will serve this Hugging Face repo (with --engine and --engine-url)
  --context N         With --expect: the context length the engine is started with
  --verify-weights    Hash each local weights file and check it against the pinned manifest
  --catalogue FILE    Read the model catalogue from a file instead of <api>/v1/models
  --force             Overwrite an existing config (keys are always kept)
  --context N         Context per stream for the memory math (default 8192)
  --bench             Run the concurrency ramp and set capacity from it

plan and bench options
  --engine KIND       plan: engine to launch (default: the configured one, else vllm with a GPU, llama.cpp without)
  --model ID          plan: one catalogue model; --quant LABEL: one build; --all: show every plan's math
  --gpu NAME:GB       plan for another machine (repeatable), with --ram GB, --unified (Apple) and --nvlink
  --slo-ttft MS       TTFT p95 limit (default 2000); --slo-gap MS: worst p95 inter-chunk gap limit (default 150)
  --max N             bench: most streams to try; --apply: write the measured capacity to the config

start options
  --drain-timeout S   On SIGINT/SIGTERM, stop taking requests and wait this long for in-flight ones (default 30);
                      a second signal stops at once
  --health-port N     Serve /metrics (Prometheus), /healthz and /readyz on this machine only (or $CUSP_HEALTH_PORT);
                      CUSP_HEALTH_HOST=0.0.0.0 lets other machines reach them

register and offer options
  --price-in USDC     Price per 1M input tokens, e.g. 0.10; --price-out USDC per 1M output tokens;
                      --price-cached USDC per 1M cached input tokens (default: the input price)
  --stake USDC        register: USDC to stake (default: the program's minimum)
  --stake-mint MINT   register: stake in cusp (CUSP USDC, the default), circle (Circle USDC) or a mint address
                      address the program allows
  --name NAME         register: provider name (at most 32 characters)
  --register-models   register: also register a served build the program does not know yet, from its pinned manifest
  --model ID          offer: only this model (repeatable); --close: close the offer instead

settle and earnings --chain options
  --rpc URL           Solana RPC (default: config rpc, $CUSP_RPC, or the public devnet endpoint)
  --cluster NAME      devnet (default) | localnet-mainnet-binary (a local validator running the mainnet program build)
  --fee-payer PATH    Keypair that pays the fee (default: the provider authority from init)
  --no-distribute     Settle only; distribute later
  --mint PUBKEY       withdraw: token mint (default: the gateway's leg-2 mint, else devnet USDC)
`;

const say = (s = ""): void => void process.stdout.write(s + "\n");
/** For --json runs: stdout carries only the JSON. */
const note = (s: string): void => void process.stderr.write(s + "\n");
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
  const expect = args.get("expect");
  if (expect) {
    if (!kind || !url) throw new Error("--expect needs --engine and --engine-url: the engine is not asked");
    // The engine will serve this Hub repo under its own name. `start` announces it only once the engine lists it.
    return { kind, url: url.replace(/\/+$/, ""), version: null, slots: null, models: [{ name: expect, path: null, repo: expect, contextLength: args.num("context") ?? null, quantization: null, supportsTools: null }] };
  }
  if (url) {
    const p = await probeEngine(url, kind);
    if (!p) throw new Error(`no ${kind ? `${kind} engine` : "chat-completions engine"} answers at ${url}`);
    return p;
  }
  for (const d of DEFAULT_ENGINE_URLS) {
    if (kind && d.kind !== kind && !(kind === "mlx" && d.kind === "llama.cpp")) continue;
    const p = await probeEngine(d.url, kind);
    if (p) return p;
  }
  throw new Error("no local engine found. Start one (for example `ollama serve`, or `llama-server -m model.gguf --jinja`), or pass --engine-url");
}

/** The memory plan for a served model, when its architecture is known. */
function planFor(m: Pick<ServedModel, "id" | "quantization" | "file" | "kvCacheDtype" | "contextLength">, hw: Hardware, o: { weightsPath?: string | null; context?: number } = {}): Plan | null {
  const arch = KNOWN_ARCH[m.id];
  if (!arch) return null;
  let weightsBytes: number | null = null;
  try {
    if (o.weightsPath && existsSync(o.weightsPath)) weightsBytes = statSync(o.weightsPath).size;
  } catch {
    /* unreadable: plan from the parameter count */
  }
  return planModel({ model: m.id, arch: { ...arch, maxContext: m.contextLength || arch.maxContext }, quantization: ggufLabel(m.file) ?? m.quantization, weightsBytes, hw, kvDtype: m.kvCacheDtype, context: o.context });
}

async function cmdInit(args: Args, home: NodeHome): Promise<void> {
  if (existsSync(home.config) && !args.has("force")) throw new Error(`${home.config} exists; pass --force to redo it (keys are kept)`);
  const api = secureApi(args.get("api") ?? DEFAULT_API);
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
  // More --engine-url flags: replicas of the same engine (one per GPU), served as one node.
  const replicaProbes = [probe];
  for (const u of args.all("engine-url").slice(1)) {
    const p = await probeEngine(u, probe.kind);
    if (!p) throw new Error(`no ${probe.kind} engine answers at ${u}`);
    if (p.kind !== probe.kind) throw new Error(`${u} runs ${p.kind}, but ${probe.url} runs ${probe.kind}; replicas must be the same engine`);
    replicaProbes.push(p);
    say(`replica      ${p.kind} ${p.version ?? ""} at ${p.url}`);
  }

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
  for (const p of replicaProbes.slice(1)) {
    const missing = models.filter((m) => !p.models.some((x) => x.name === m.engineModel));
    if (missing.length) throw new Error(`replica ${p.url} does not serve ${missing.map((m) => m.engineModel).join(", ")}; every replica must serve the same models`);
  }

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

  const ests = replicaProbes.map((p) => estimateCapacity(p, hw));
  const est = { capacity: ests.reduce((a, e) => a + e.capacity, 0), why: ests.length > 1 ? `${ests.length} replicas: ${ests.map((e) => e.capacity).join(" + ")} (${ests[0]!.why})` : ests[0]!.why };
  let capacity = args.num("capacity") ?? est.capacity;
  let why = args.has("capacity") ? "set by --capacity" : est.why;
  // The memory math, shown for each model whose architecture is known.
  const plans = models.map((m) => planFor(m, hw, { weightsPath: probe.models.find((x) => x.name === m.engineModel)?.path, context: args.num("context") })).filter((p): p is Plan => !!p);
  for (const p of plans) {
    say(`memory       ${p.model} (${p.quantization})`);
    for (const l of p.lines) say(`  ${l}`);
  }
  const fitStreams = plans.length ? Math.min(...plans.map((p) => p.streams)) : null;
  if (!args.has("capacity") && fitStreams !== null) {
    if (!probe.slots && (probe.kind === "vllm" || probe.kind === "sglang")) {
      capacity = Math.max(1, fitStreams) * replicaProbes.length;
      why = `memory fits ${fitStreams} streams at ${plans[0]!.contextPerStream} context${replicaProbes.length > 1 ? ` per replica, × ${replicaProbes.length}` : ""}`;
    } else if (fitStreams >= 1 && fitStreams * replicaProbes.length < capacity) {
      say(`  note: ${capacity} at once may run out of KV memory: the math fits ${fitStreams} at ${plans[0]!.contextPerStream} context`);
    }
  }
  if (args.has("bench") && !args.has("capacity")) {
    const { concurrencyRamp } = await import("./bench");
    const m = models[0]!;
    say(`bench        concurrency ramp on ${m.engineModel} (SLO: TTFT p95 ≤ ${args.num("slo-ttft") ?? 2000} ms, gap p95 ≤ ${args.num("slo-gap") ?? 150} ms)`);
    const r = await concurrencyRamp({ url: probe.url, kind: probe.kind, engineModel: m.engineModel }, { max: args.num("max") ?? Math.max(capacity, fitStreams ?? 1, 1) * 2, slo: { ttftMs: args.num("slo-ttft") ?? 2000, gapP95Ms: args.num("slo-gap") ?? 150 }, onStep: (s) => say(`  ${fmtStep(s)}`) });
    capacity = r.capacity;
    why = `ramp test: ${r.stoppedBecause}`;
  }
  say(`capacity     ${capacity} at once (${why})`);

  const cfg: NodeConfig = {
    v: 1,
    api,
    provider,
    authorityKeyPath,
    receiptKeyPath: home.receiptKey,
    engine: { kind: probe.kind, url: probe.url, version: probe.version, ...(replicaProbes.length > 1 ? { replicas: replicaProbes.map((p) => p.url) } : {}) },
    gpuClass: hw.gpuClass,
    capacity,
    models,
    statusPort: args.num("status-port") ?? DEFAULT_STATUS_PORT,
    rpc: null,
    createdAt: new Date().toISOString(),
  };
  writeConfig(home.config, cfg);
  say(`\nwrote ${home.config}`);
  await tellNode(home, "next: cusp-node start");
}

/** After the config changed: wait until the running node uses it, and say what happened to it. */
async function tellNode(home: NodeHome, otherwise: string | null, out: (s: string) => void = say): Promise<void> {
  const line = appliedLine(await applyConfig(home));
  if (line) out(line);
  else if (otherwise) out(otherwise);
}

async function cmdStart(args: Args, home: NodeHome): Promise<void> {
  const load = () => {
    const config = readConfig(home.config);
    config.api = secureApi(args.get("api") ?? config.api);
    return { config, receiptKey: readKeyFile(config.receiptKeyPath) };
  };
  load();
  const prev = readState(home.state);
  if (prev && prev.link.phase !== "stopped" && prev.pid !== process.pid && pidAlive(prev.pid)) throw new Error(`a node is already running from ${home.dir} (pid ${prev.pid}); cusp-node restart restarts it`);
  const log = (s: string) => say(`${new Date().toISOString()} ${s}`);
  const drainMs = Math.max(0, Number(args.get("drain-timeout") ?? 30)) * 1000;
  const node = superviseNode({
    home,
    load,
    drainMs,
    log,
    start: ({ config: cfg, receiptKey }, before) => {
      log(`cusp-node ${NODE_VERSION}: ${cfg.models.map((m) => `${m.id} (${m.quantization})`).join(", ")} via ${cfg.engine.kind} at ${cfg.engine.url}, capacity ${cfg.capacity}`);
      if (cfg.statusPort) log(`local status at http://127.0.0.1:${cfg.statusPort}/status`);
      return runNode({
        config: cfg,
        receiptKey,
        home,
        log,
        healthPort: args.num("health-port"),
        ...(before ? { bootAt: Date.now(), coldStartMs: before.load?.coldStartMs ?? null } : {}),
        onEvent: (e) => log(`${e.ok ? "served" : "failed"} ${e.id} ${e.model} ${e.ok ? `${e.promptTokens}+${e.completionTokens} tokens, ttft ${Math.round(e.ttftMs)} ms, ${Math.round(e.latencyMs)} ms` : e.code}`),
      });
    },
  });
  await new Promise<void>((resolve) => {
    let signals = 0;
    const bye = (sig: string) => {
      log(++signals === 1 && drainMs > 0 ? `${sig}: draining (send it again to stop at once)` : `${sig}: stopping`);
      void node.shutdown().then(resolve);
    };
    process.on("SIGINT", () => bye("SIGINT"));
    process.on("SIGTERM", () => bye("SIGTERM"));
  });
  process.removeAllListeners("SIGINT");
  process.removeAllListeners("SIGTERM");
}

/** Restart in place. A node that runs as a login service is restarted by the installer's `restart` (node/install). */
async function cmdRestart(home: NodeHome): Promise<void> {
  const r = await requestRestart(home);
  if (r.kind === "applied") {
    say(appliedLine(r, "restarted")!);
    if (r.state.version !== NODE_VERSION) say(`it still runs cusp-node ${r.state.version}: stop it (Ctrl-C, or kill ${r.pid}) and run cusp-node start for ${NODE_VERSION}`);
    return;
  }
  if (r.kind === "not-running") throw new Error(`no node is running from ${home.dir}: start it with cusp-node start`);
  if (r.kind === "too-old") throw new Error(`the running node (pid ${r.pid}) is cusp-node ${r.version}, which cannot restart itself: stop it (Ctrl-C, or kill ${r.pid}; requests in flight finish first), then run cusp-node start`);
  throw new Error(appliedLine(r)!);
}

/** Have the gateway read the change this command just made on chain, so no one has to restart or wait. */
async function tellGateway(cfg: NodeConfig, steps: { signature: string | null }[], seen?: (s: GatewaySync) => boolean, out: (s: string) => void = say): Promise<void> {
  if (!steps.some((x) => x.signature)) return;
  out(syncLine(await syncGateway(cfg, seen)));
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
  say(`gateway      ${cfg.api}${s ? `: ${s.draining && running ? "draining" : s.link.phase}${s.link.status ? `, provider status ${s.link.status}` : ""}` : ""}`);
  if (s?.link.lastClose && s.link.phase !== "connected") say(`last close   ${s.link.lastClose.code} ${s.link.lastClose.reason}`);
  const signer = s?.signer ?? readKeyFile(cfg.receiptKeyPath).publicKey;
  say(`provider     ${cfg.provider}`);
  say(`receipt key  ${signer}`);
  if (running && s!.link.status === "unregistered") say(`next steps   ${nextSteps(cfg, signer)}`);
  say(`engine       ${cfg.engine.kind} ${cfg.engine.version ?? ""} at ${(cfg.engine.replicas ?? [cfg.engine.url]).join(", ")}`);
  for (const m of cfg.models) say(`  model      ${m.id} ${m.quantization} ← ${m.engineModel} (manifest ${m.manifestRoot.slice(0, 12)}…${m.weightsChecked ? ", weights checked" : ""})`);
  if (s) {
    say(`in flight    ${running ? s.inflight : 0} of ${s.capacity}`);
    say(`today        ${s.today.requests} served, ${s.today.failed} failed, ${s.today.promptTokens + s.today.completionTokens} tokens, earned ${fmtUsdc(s.today.earnedMicro)} USDC`);
    const w = s.window;
    if (w && w.n) say(`serving      last ${w.n}: TTFT p50 ${w.ttftP50Ms ?? "?"} ms / p95 ${w.ttftP95Ms ?? "?"} ms, gap p95 ${w.gapP95Ms ?? "?"} ms, decode ${w.decodeTpsP50 ?? "?"} tok/s, cache hits ${w.cacheHitRatio === null ? "?" : `${Math.round(w.cacheHitRatio * 100)} %`}, goodput ${w.goodput === null ? "?" : `${Math.round(w.goodput * 100)} %`}`);
    const es = s.engineStats;
    if (running && es) say(`engine load  ${es.running ?? "?"} running, ${es.waiting ?? "?"} waiting, KV cache ${es.kvUsage === null ? "?" : `${Math.round(es.kvUsage * 100)} %`} full`);
    for (const a of s.admission ?? []) say(`admission    ${a.model}: ${a.passed ? "passed" : `FAILED ${a.failed.join(", ")}`} (${new Date(a.at).toISOString()})${a.passed ? "" : "; see cusp-node checks"}`);
    // The voucher book is the source of truth: `settle` updates it while the node may be stopped.
    const book = existsSync(home.vouchers) ? new VoucherStore(home.vouchers) : null;
    const unsettled = book ? book.unsettled() : s.total.unsettledMicro;
    say(`all time     ${s.total.requests} served, earned ${fmtUsdc(book ? book.total() : s.total.earnedMicro)} USDC (${fmtUsdc(unsettled)} not yet settled)`);
  }
  if (args.has("chain")) await printChain(args, cfg);
}

/** The provider's account and offers on the CUSP program (devnet). */
async function printChain(args: Args, cfg: NodeConfig): Promise<void> {
  const { Connection, PublicKey } = await import("@solana/web3.js");
  const { CuspProgramClient } = await import("@cusp/sdk/program");
  const { DEVNET_RPC } = await import("./settle");
  const client = new CuspProgramClient(new Connection(args.get("rpc") ?? cfg.rpc ?? process.env.CUSP_RPC ?? DEVNET_RPC, "confirmed"));
  const authority = new PublicKey(cfg.provider);
  const p = await client.fetchProvider(authority);
  if (!p) return say(`on chain     not registered. Next steps: ${nextSteps(cfg, readKeyFile(cfg.receiptKeyPath).publicKey)}`);
  const keyOwner = await client.receiptKeyOwner(new PublicKey(readKeyFile(cfg.receiptKeyPath).publicKey));
  say(`on chain     ${p.status}${p.statusReason && p.statusReason !== "0".repeat(64) ? ` (${p.statusReason.slice(0, 12)}…)` : ""}, stake ${fmtUsdc(p.stake)} USDC${p.unbondingAmount ? `, ${fmtUsdc(p.unbondingAmount)} unbonding` : ""}, ${p.receiptKeys} receipt key(s)${keyOwner?.equals(authority) ? " incl. this node's" : "; this node's key is NOT registered"}`);
  for (const m of cfg.models) {
    const o = await client.fetchOffer(authority, m.manifestRoot);
    say(`  offer      ${m.id}: ${o ? `${o.active ? "active" : "closed"} v${o.version}, ${fmtUsdc(o.priceIn)} in / ${fmtUsdc(o.priceOut)} out / ${fmtUsdc(o.priceCached)} cached USDC per 1M, ${o.quantization}, context ${o.contextLength}` : "none: run cusp-node register or offer"}`);
  }
}

async function cmdEarnings(args: Args, home: NodeHome): Promise<void> {
  const store = new VoucherStore(existsSync(home.vouchers) ? home.vouchers : null);
  const rows = Object.entries(store.book.channels);
  if (args.has("json")) return say(JSON.stringify({ today: store.earnedToday().toString(), total: store.total().toString(), unsettled: store.unsettled().toString(), channels: store.book.channels }, null, 2));
  if (!rows.length) return say("no vouchers yet: the gateway sends one after each checked response once your provider has a payout channel");
  say(`today ${fmtUsdc(store.earnedToday())} · total ${fmtUsdc(store.total())} · unsettled ${fmtUsdc(store.unsettled())} USDC`);
  let chain: Map<string, { depositMicro: bigint; settledMicro: bigint } | null> | null = null;
  if (args.has("chain")) {
    const cfg = readConfig(home.config);
    const { readChannel, DEVNET_RPC } = await import("./settle");
    const { Connection } = await import("@solana/web3.js");
    const conn = new Connection(args.get("rpc") ?? cfg.rpc ?? process.env.CUSP_RPC ?? DEVNET_RPC, "confirmed");
    chain = new Map();
    for (const [ch] of rows) chain.set(ch, await readChannel(conn, ch));
  }
  for (const [ch, r] of rows) {
    const c = chain?.get(ch);
    const onChain = chain ? (c ? `; on chain: deposit ${fmtUsdc(c.depositMicro)}, settled ${fmtUsdc(c.settledMicro)}` : "; not found on chain") : "";
    say(`  ${ch}: cumulative ${fmtUsdc(r.latest.cumulative)}, settled ${fmtUsdc(r.settled)}, last ${new Date(r.receivedAt).toISOString()}${onChain}`);
  }
}

async function cmdSettle(args: Args, home: NodeHome): Promise<void> {
  const cfg = readConfig(home.config);
  const { settleAll, DEVNET_RPC, TREASURY_OWNERS } = await import("./settle");
  const cluster = (args.get("cluster") ?? "devnet") as keyof typeof TREASURY_OWNERS;
  if (!(cluster in TREASURY_OWNERS)) throw new Error(`--cluster must be one of ${Object.keys(TREASURY_OWNERS).join(", ")}`);
  const rpc = args.get("rpc") ?? cfg.rpc ?? process.env.CUSP_RPC ?? DEVNET_RPC;
  const payerPath = args.get("fee-payer") ?? cfg.authorityKeyPath;
  if (!payerPath) throw new Error("settle needs a key to pay the fee: pass --fee-payer <keypair file> (the provider authority from init is used when this node holds it)");
  if (!existsSync(home.vouchers)) return say("no vouchers to settle yet");
  const store = new VoucherStore(home.vouchers);
  const results = await settleAll({ rpc, cluster, feePayer: readKeyFile(payerPath), store, provider: cfg.provider, distribute: !args.has("no-distribute") });
  if (args.has("json")) {
    say(JSON.stringify(results, null, 2));
    return tellGateway(cfg, results, undefined, note);
  }
  for (const r of results) {
    if (r.skipped) say(`  ${r.channel}: ${r.skipped}`);
    else say(`  ${r.channel}: settled ${fmtUsdc(r.settledBeforeMicro)} → ${fmtUsdc(r.settledAfterMicro)} USDC, tx ${r.signature}`);
  }
  await tellGateway(cfg, results);
}

function fmtStep(s: import("./bench").StepResult): string {
  return `${String(s.concurrency).padStart(3)} streams: ${String(s.tokensPerSec).padStart(7)} tok/s, TTFT p95 ${s.ttftP95Ms === null ? "?" : Math.round(s.ttftP95Ms)} ms, worst gap p95 ${s.gapP95Ms === null ? "?" : Math.round(s.gapP95Ms)} ms${s.errors ? `, ${s.errors} errors` : ""}${s.withinSlo ? "" : `  ✗ ${s.why}`}`;
}

/** This machine, or one described with --gpu NAME:GB (repeatable), --ram GB, --unified and --nvlink, to plan a rental. */
function hardwareFor(args: Args): Hardware {
  const gpuArgs = args.all("gpu");
  if (!gpuArgs.length && !args.get("ram") && !args.has("unified")) return detectHardware();
  const gpus = gpuArgs.map((g) => {
    const i = g.lastIndexOf(":");
    const vramGb = Number(g.slice(i + 1));
    if (i <= 0 || !Number.isFinite(vramGb) || vramGb <= 0) throw new Error(`--gpu ${g}: expected NAME:GB, e.g. "RTX 4090:24"`);
    return { name: g.slice(0, i), vramGb };
  });
  const ramGb = args.num("ram") ?? Math.max(16, gpus.reduce((a, g) => a + g.vramGb, 0) * 2);
  const unifiedMemory = args.has("unified");
  const cpu = unifiedMemory ? "Apple (described)" : "described machine";
  const h = { platform: process.platform, cpu, ramGb, gpus, unifiedMemory };
  return { ...h, gpuClass: gpuClassOf(h), interconnect: gpus.length > 1 ? (args.has("nvlink") ? "nvlink" : "pcie") : null };
}

async function cmdPlan(args: Args, home: NodeHome): Promise<void> {
  const hw = hardwareFor(args);
  const { enginePreset } = await import("./presets");
  const { recommend } = await import("./sizing");
  const cfg = existsSync(home.config) ? readConfig(home.config) : null;
  const engine = (args.get("engine") ?? cfg?.engine.kind ?? (hw.gpus.length ? "vllm" : "llama.cpp")) as EngineKind;
  if (!ENGINE_KINDS.includes(engine)) throw new Error(`--engine must be one of ${ENGINE_KINDS.join(", ")}`);
  const catalogue: CatalogueModel[] = args.get("catalogue") ? (JSON.parse(readFileSync(args.get("catalogue")!, "utf8")) as CatalogueModel[]) : await fetchCatalogue((args.get("api") ?? cfg?.api ?? DEFAULT_API).replace(/\/+$/, ""));
  const want = args.get("model");
  const cands = catalogue
    .filter((m) => KNOWN_ARCH[m.id] && (!want || m.id === want))
    .flatMap((m) =>
      m.manifests
        .filter((x) => !args.get("quant") || (ggufLabel(x.file) ?? x.quantization).toLowerCase() === args.get("quant")!.toLowerCase())
        .filter((x) => (engine === "vllm" || engine === "sglang" ? !x.file : engine === "llama.cpp" || engine === "ollama" ? !!x.file : true))
        .map((x) => ({ model: m.id, manifest: x, arch: { ...KNOWN_ARCH[m.id]!, maxContext: m.contextLength || KNOWN_ARCH[m.id]!.maxContext } })),
    );
  if (!cands.length) throw new Error(`no catalogue build with a known architecture matches${want ? ` ${want}` : ""} for ${engine}`);
  const inputs = cands.map((c) => ({ model: c.model, arch: c.arch, quantization: ggufLabel(c.manifest.file) ?? c.manifest.quantization, hw, context: args.num("context") }));
  const { best, plans } = recommend(inputs, args.num("min-streams") ?? 2);
  const pick = best ? cands[plans.indexOf(best)]! : null;
  const preset = best && pick ? enginePreset({ engine, model: pick.model, repo: pick.manifest.repo, commit: pick.manifest.commit, file: pick.manifest.file, servedName: pick.model.split("/")[1]!, plan: best, hw, experts: pick.arch.experts }) : null;
  if (args.has("json")) return say(JSON.stringify({ hardware: hw, engine, plans: plans.map((p, k) => ({ ...p, manifest: cands[k]!.manifest })), best: best ? { ...best, manifest: pick!.manifest } : null, preset }, null, 2));
  say(`machine      ${hw.cpu}, ${Math.round(hw.ramGb)} GB RAM${hw.gpus.length ? `, ${hw.gpus.map((g) => `${g.name} ${Math.round(g.vramGb)} GB`).join(", ")}${hw.interconnect ? ` (${hw.interconnect})` : ""}` : ""}`);
  say(`engine       ${engine}\n`);
  for (const [k, p] of plans.entries()) {
    say(`${p === best ? "→" : " "} ${p.model} ${p.quantization} (${cands[k]!.manifest.repo}${cands[k]!.manifest.file ? ` ${cands[k]!.manifest.file}` : ""}): ${p.fits ? `${p.streams} streams` : "does not fit"}`);
    if (p === best || args.has("all")) for (const l of p.lines) say(`    ${l}`);
  }
  if (!preset) return say("\nnothing fits this machine; try a smaller model or quantization");
  say(`\nlaunch (${preset.replicas} replica${preset.replicas > 1 ? "s" : ""}${preset.tensorParallel > 1 ? `, tensor parallel ${preset.tensorParallel}` : ""}${preset.expertParallel ? ", expert parallel" : ""}):`);
  for (const c of preset.commands) say(`  ${c}`);
  const f = preset.features;
  say(`features     continuous batching ${f.continuousBatching ? "on" : "no"}, chunked prefill ${f.chunkedPrefill ? "on" : "no"}, prefix caching ${f.prefixCaching ? "on" : "no"}, FlashAttention ${f.flashAttention ? "on" : "no"}`);
  for (const n of preset.notes) say(`note         ${n}`);
  if (preset.speculative) say(`speculative  measure first: cusp-node bench --spec <url of an engine started with the speculative flags>`);
  say(`then         cusp-node init${preset.urls.length > 1 ? preset.urls.map((u) => ` --engine-url ${u}`).join("") : ` --engine-url ${preset.urls[0]}`}`);
}

async function cmdBench(args: Args, home: NodeHome): Promise<void> {
  const cfg = readConfig(home.config);
  const { concurrencyRamp, specCompare } = await import("./bench");
  const m = cfg.models[0]!;
  const target = { url: args.get("engine-url") ?? cfg.engine.url, kind: cfg.engine.kind as EngineKind, engineModel: m.engineModel };
  const slo = { ttftMs: args.num("slo-ttft") ?? 2000, gapP95Ms: args.num("slo-gap") ?? 150 };
  if (args.get("spec")) {
    const { specBreakEven } = await import("./presets");
    const r = await specCompare(target, { ...target, url: args.get("spec")! }, { requests: args.num("requests") ?? 8 });
    if (args.has("json")) return say(JSON.stringify(r, null, 2));
    say(`plain        ${r.baseline.tokensPerSec} tok/s (TTFT p50 ${r.baseline.ttftP50Ms} ms)`);
    say(`speculative  ${r.speculative.tokensPerSec} tok/s (TTFT p50 ${r.speculative.ttftP50Ms} ms)`);
    say(`verdict      ${r.recommend ? "turn it on" : "leave it off"}: ${r.why}`);
    say(`break-even   with 4 draft tokens a draft costing 5 % of the target needs ${Math.round(specBreakEven(4, 0.05) * 100)} % acceptance, 20 % needs ${Math.round(specBreakEven(4, 0.2) * 100)} %`);
    return;
  }
  say(`concurrency ramp on ${m.engineModel} at ${target.url} (SLO: TTFT p95 ≤ ${slo.ttftMs} ms, worst gap p95 ≤ ${slo.gapP95Ms} ms)`);
  const r = await concurrencyRamp(target, { max: args.num("max") ?? Math.max(2, cfg.capacity * 2), slo, maxTokens: args.num("max-tokens"), onStep: (s) => !args.has("json") && say(`  ${fmtStep(s)}`) });
  const json = args.has("json");
  if (json) say(JSON.stringify(r, null, 2));
  else say(`capacity     ${r.capacity} (${r.stoppedBecause}); config says ${cfg.capacity}`);
  if (args.has("apply") && r.capacity !== cfg.capacity) {
    cfg.capacity = r.capacity;
    writeConfig(home.config, cfg);
    if (!json) say(`wrote capacity ${r.capacity} to ${home.config}`);
    await tellNode(home, "it is advertised when the node starts", json ? note : say);
  } else if (json) return;
  else if (r.capacity !== cfg.capacity) say("run with --apply to advertise it");
}

/** The RPC for program writes: devnet by default; a validator on this machine is allowed too (still never mainnet). */
function chainRpc(args: Args, cfg: NodeConfig, devnet: string): { rpc: string; allowLocalValidator: boolean } {
  const rpc = args.get("rpc") ?? cfg.rpc ?? process.env.CUSP_RPC ?? devnet;
  return { rpc, allowLocalValidator: /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(rpc) };
}

async function pricesFrom(args: Args, models: { id: string }[]): Promise<Map<string, import("./register").Prices>> {
  const { usdcPerMillion } = await import("./register");
  const out = new Map<string, import("./register").Prices>();
  const pin = args.get("price-in");
  const pout = args.get("price-out");
  if (!pin || !pout) return out;
  const p = { priceIn: usdcPerMillion(pin), priceOut: usdcPerMillion(pout), priceCached: usdcPerMillion(args.get("price-cached") ?? pin) };
  for (const m of models) out.set(m.id, p);
  return out;
}

function printSteps(steps: import("./register").Step[], cfg: NodeConfig, page: "register" | "prices"): void {
  for (const s of steps) {
    if (s.signature) say(`  ${s.what}: ${s.signature}`);
    else say(`  ${s.what}: unsigned, sign with your wallet and send:\n    ${s.unsigned}`);
  }
  if (!steps.some((s) => s.unsigned)) return;
  const url = dashboardUrl(cfg, readKeyFile(cfg.receiptKeyPath).publicKey, page);
  say("Nothing is on chain yet: this node watches your wallet and cannot sign for it. These transactions expire in about a minute.");
  if (url) say(`or sign in the app: ${url}`);
}

/** `cusp` (the settlement mint) is the default; `circle` is Circle's devnet USDC; anything else is a mint address. */
function stakeMintArg(v: string | undefined): string | null {
  if (!v || v === "cusp") return null;
  if (v === "circle") return "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) throw new Error("--stake-mint must be cusp, circle or a mint address");
  return v;
}

async function cmdRegister(args: Args, home: NodeHome): Promise<void> {
  const cfg = readConfig(home.config);
  const { register } = await import("./register");
  const { DEVNET_RPC } = await import("./settle");
  const prices = await pricesFrom(args, cfg.models);
  const stake = args.get("stake");
  const r = await register({
    ...chainRpc(args, cfg, DEVNET_RPC),
    config: cfg,
    receiptKey: readKeyFile(cfg.receiptKeyPath),
    authorityKey: cfg.authorityKeyPath ? readKeyFile(cfg.authorityKeyPath) : null,
    name: args.get("name") ?? `cusp-node ${cfg.gpuClass ?? "provider"}`.slice(0, 32),
    stake: stake ? (await import("./withdraw")).parseAmount(stake) : null,
    stakeMint: stakeMintArg(args.get("stake-mint")),
    prices,
    registerModels: args.has("register-models"),
    log: (s) => !args.has("json") && say(s),
  });
  const signer = readKeyFile(cfg.receiptKeyPath).publicKey;
  const inGateway = (g: GatewaySync) => g.signers.includes(signer);
  if (args.has("json")) {
    say(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
    return tellGateway(cfg, r.steps, inGateway, note);
  }
  say(`provider ${r.provider}`);
  printSteps(r.steps, cfg, "register");
  if (!r.steps.length) say("  nothing to do: already registered with this receipt key and these offers");
  if (r.view) say(`on chain: ${r.view.status}, stake ${fmtUsdc(r.view.stake)} USDC, ${r.view.receiptKeys} receipt key(s), ${r.view.offers} offer(s)`);
  await tellGateway(cfg, r.steps, inGateway);
}

async function cmdStake(args: Args, home: NodeHome): Promise<void> {
  const cfg = readConfig(home.config);
  const action = args._[1] as import("./register").StakeAction | undefined;
  if (!action || !["add", "unstake", "withdraw"].includes(action)) throw new Error("usage: cusp-node stake add <USDC> | unstake <USDC> | withdraw");
  const { stake } = await import("./register");
  const { DEVNET_RPC } = await import("./settle");
  const amount = args._[2] ? (await import("./withdraw")).parseAmount(args._[2]) : null;
  const r = await stake({
    ...chainRpc(args, cfg, DEVNET_RPC),
    config: cfg,
    receiptKey: readKeyFile(cfg.receiptKeyPath),
    authorityKey: cfg.authorityKeyPath ? readKeyFile(cfg.authorityKeyPath) : null,
    action,
    amount,
  });
  if (args.has("json")) {
    say(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
    return tellGateway(cfg, r.steps, undefined, note);
  }
  printSteps(r.steps, cfg, "prices");
  const v = r.view;
  say(`stake ${fmtUsdc(v.stake)} USDC${v.unbondingAmount ? `; ${fmtUsdc(v.unbondingAmount)} unbonding until ${new Date(v.unbondingAt * 1000).toISOString()}` : ""}`);
  await tellGateway(cfg, r.steps);
}

async function cmdOffer(args: Args, home: NodeHome): Promise<void> {
  const cfg = readConfig(home.config);
  const { offer } = await import("./register");
  const { DEVNET_RPC } = await import("./settle");
  const only = args.all("model");
  const r = await offer({
    ...chainRpc(args, cfg, DEVNET_RPC),
    config: cfg,
    receiptKey: readKeyFile(cfg.receiptKeyPath),
    authorityKey: cfg.authorityKeyPath ? readKeyFile(cfg.authorityKeyPath) : null,
    prices: await pricesFrom(args, cfg.models),
    only,
    close: args.has("close"),
  });
  // The gateway shows a model's newest active offer: the version just written, or none after --close.
  const inGateway = (g: GatewaySync) => !g.offers || r.offers.every((o) => (o.active ? (g.offers![o.model]?.version ?? 0) >= (o.version ?? 0) : !g.offers![o.model]));
  if (args.has("json")) {
    say(JSON.stringify(r, null, 2));
    return tellGateway(cfg, r.steps, inGateway, note);
  }
  printSteps(r.steps, cfg, "prices");
  for (const o of r.offers) say(`  ${o.model}: ${o.active === null ? "no offer" : `version ${o.version}, ${o.active ? "active" : "closed"}`}`);
  await tellGateway(cfg, r.steps, inGateway);
}

async function cmdChecks(args: Args, home: NodeHome): Promise<void> {
  const cfg = readConfig(home.config);
  const { pullAdmission, hintFor } = await import("./admission");
  const reports = await pullAdmission(cfg.api, cfg.provider, readKeyFile(cfg.receiptKeyPath));
  if (args.has("json")) return say(JSON.stringify(reports, null, 2));
  if (!reports.length) return say(`no admission results yet. The verifier runs admission once the node is connected and its models are listed (provider ${cfg.provider}); unregistered providers get test requests only.\nnext steps: ${nextSteps(cfg, readKeyFile(cfg.receiptKeyPath).publicKey)}`);
  for (const r of reports) {
    say(`${r.passed ? "PASS" : "FAIL"}  ${r.model} (manifest ${r.manifestRoot.slice(0, 12)}…), ${new Date(r.at).toISOString()}`);
    for (const c of r.checks) {
      say(`  ${c.ok ? "ok  " : "FAIL"}  ${c.name}${c.detail ? `: ${c.detail}` : ""}`);
      const h = c.ok ? null : hintFor(c);
      if (h) say(`        fix: ${h}`);
    }
  }
}

async function cmdWithdraw(args: Args, home: NodeHome): Promise<void> {
  const cfg = readConfig(home.config);
  const to = args.get("to");
  if (!to) throw new Error("withdraw needs --to <wallet pubkey>");
  if (!cfg.authorityKeyPath) throw new Error("this node does not hold the provider authority key; withdraw from the wallet itself, or run `cusp-node login --keypair <file>`");
  const { withdraw, parseAmount, DEVNET_USDC } = await import("./withdraw");
  const { DEVNET_RPC, TREASURY_OWNERS } = await import("./settle");
  const cluster = (args.get("cluster") ?? "devnet") as keyof typeof TREASURY_OWNERS;
  if (!(cluster in TREASURY_OWNERS)) throw new Error(`--cluster must be one of ${Object.keys(TREASURY_OWNERS).join(", ")}`);
  let mint = args.get("mint");
  if (!mint) {
    const { pullLeg2Facts } = await import("./voucher-pull");
    mint = (await pullLeg2Facts(cfg.api, cfg.provider, readKeyFile(cfg.receiptKeyPath)).catch(() => null))?.mint ?? DEVNET_USDC;
  }
  const amountArg = args.get("amount");
  const r = await withdraw({ rpc: args.get("rpc") ?? cfg.rpc ?? process.env.CUSP_RPC ?? DEVNET_RPC, cluster, authority: readKeyFile(cfg.authorityKeyPath), to, mint, amount: amountArg && amountArg !== "all" ? parseAmount(amountArg) : null });
  if (args.has("json")) return say(JSON.stringify(r, null, 2));
  if (!r.signature) return say(`nothing to withdraw: ${r.from} holds 0 of ${r.mint}`);
  say(`sent ${fmtUsdc(r.amountMicro)} USDC from ${r.from} to ${r.to}, tx ${r.signature}`);
}

async function cmdLogin(args: Args, home: NodeHome): Promise<void> {
  const cfg = readConfig(home.config);
  // Absolute: the node may run from another directory (a login service does).
  const path = args.get("keypair") ? resolve(args.get("keypair")!) : undefined;
  const pub = args.get("pubkey");
  if (!path && !pub) throw new Error("login needs --keypair <Solana keypair file> (the node can then register, settle and withdraw) or --pubkey <wallet> (register and withdraw from the wallet; the node only serves)");
  const before = cfg.provider;
  if (path) {
    const k = readKeyFile(path);
    cfg.provider = k.publicKey;
    cfg.authorityKeyPath = path;
  } else {
    const { PublicKey } = await import("@solana/web3.js");
    cfg.provider = new PublicKey(pub!).toBase58();
    cfg.authorityKeyPath = null;
  }
  writeConfig(home.config, cfg);
  say(`provider authority: ${cfg.provider}${path ? ` (key ${path})` : " (watch-only: this node cannot sign for it)"}`);
  say(`receipt key:        ${readKeyFile(cfg.receiptKeyPath).publicKey} (stays on this node)`);
  await tellNode(home, null);
  if (args.has("register")) {
    say("registering on the CUSP program …");
    return cmdRegister(args, home);
  }
  if (before !== cfg.provider) say(`changed from ${before}: register this receipt key under the new authority next (cusp-node register)`);
}

/** Aliases the installer and Docker image use: --gateway for --api, --engine <url> for --engine-url. */
function normalize(args: Args): Args {
  if (!args.get("api") && args.get("gateway")) args.set("api", args.get("gateway")!);
  const engine = args.get("engine");
  if (engine && /^https?:\/\//.test(engine) && !args.get("engine-url")) {
    args.set("engine-url", engine);
    args.delete("engine");
  }
  return args;
}

const CHAIN_COMMANDS = new Set(["register", "offer", "stake", "settle", "withdraw"]);

async function dispatch(cmd: string | undefined, args: Args, home: NodeHome): Promise<void> {
  if (CHAIN_COMMANDS.has(cmd ?? "") || args.has("chain") || (cmd === "login" && args.has("register"))) (await import("./deps")).assertSolanaDeps();
  switch (cmd) {
    case "init":
      return cmdInit(args, home);
    case "start":
      return cmdStart(args, home);
    case "restart":
      return cmdRestart(home);
    case "status":
      return cmdStatus(args, home);
    case "earnings":
      return cmdEarnings(args, home);
    case "settle":
      return cmdSettle(args, home);
    case "withdraw":
      return cmdWithdraw(args, home);
    case "checks":
    case "admission":
      return cmdChecks(args, home);
    case "login":
      return cmdLogin(args, home);
    case "plan":
      return cmdPlan(args, home);
    case "register":
      return cmdRegister(args, home);
    case "offer":
      return cmdOffer(args, home);
    case "stake":
      return cmdStake(args, home);
    case "bench":
      return cmdBench(args, home);
    case "version":
    case "--version":
      return say(NODE_VERSION);
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return say(HELP);
    default:
      if (args.has("help")) return say(HELP);
      throw new Error(`unknown command ${cmd}; see cusp-node help`);
  }
}

/**
 * Run one command. Resolves with 0, rejects on failure; never calls process.exit (node/install/src/entry.ts wraps it
 * and maps a rejection to exit code 1).
 */
export async function main(argv = process.argv.slice(2)): Promise<number> {
  const args = normalize(parseArgs(argv, ["json", "force", "verify-weights", "help", "yes", "chain", "no-distribute", "bench", "apply", "all", "unified", "nvlink", "register-models", "close", "register"]));
  const home = nodeHome(args.get("home") || process.env.CUSP_NODE_HOME || process.env.CUSP_HOME || undefined);
  await dispatch(args._[0], args, home);
  return 0;
}

/** Like `main`, but never rejects: errors are printed and the exit code returned. */
export async function run(argv = process.argv.slice(2)): Promise<number> {
  try {
    return await main(argv);
  } catch (e) {
    process.stderr.write(`cusp-node: ${e instanceof Error ? e.message : String(e)}\n`);
    if (process.env.CUSP_DEBUG && e instanceof Error) process.stderr.write(`${e.stack}\n${e.cause ? `cause: ${String((e.cause as Error).stack ?? e.cause)}\n` : ""}`);
    return 1;
  }
}

/** True only when this file itself is the program (tsx src/cli.ts, or the esbuild bundle), never when imported. */
function isEntry(): boolean {
  try {
    const self = fileURLToPath(import.meta.url);
    if (!/(^|[\\/])(cli\.ts|cusp-node\.mjs)$/.test(self) || !process.argv[1]) return false;
    return realpathSync(process.argv[1]) === realpathSync(self);
  } catch {
    return false;
  }
}
if (isEntry()) void run().then((code) => process.exit(code));
