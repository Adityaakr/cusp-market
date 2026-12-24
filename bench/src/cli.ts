/**
 * cusp-bench
 *
 *   run      replay a trace against an engine or the gateway and write a run
 *   compare  compare two runs that differ in one setting
 *   report   print a run again
 *   stub     serve the stub engine (not a model)
 *   local    run everything on this machine with the stub: what CI does
 *
 * `npm run bench -- help` lists the options.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { compare, NotComparable, renderComparison } from "./compare";
import { local } from "./local";
import { DEFAULT_SLO } from "./metrics";
import { loadQuality } from "./quality";
import { renderRun } from "./report";
import { run, type Run } from "./run";
import { DEFAULT_STUB, STUB_MODEL, StubEngine } from "./stub-engine";
import { CACHE_MODES, loadTrace, sliceTrace, type CacheMode } from "./trace";

const HELP = `cusp-bench run --url URL --model NAME --out RUN.json [options]
  --target engine|gateway   what URL is (default engine)
  --api-key-env VAR         environment variable that holds the API key (default CUSP_API_KEY for the gateway)
  --only NAME               gateway: send everything to this provider (repeatable)
  --trace NAME|FILE         hour, burst, smoke, holdout, or a trace file (default burst)
  --window FROM-TO          replay only this part of the trace, in seconds
  --cache cold|warm|none    (default cold)
  --pin NAME=VALUE          what was tested: engine, version, hardware, quantization, settings (repeatable)
  --name NAME               name of the run in reports (default: the output file's name)
  --usd-per-hour N          what the hardware costs, for cost per 1,000 passing replies
  --metrics-url URL         the engine's Prometheus endpoint, for peak memory and queue
  --ttft-ms N  --gap-ms N  --last-ms N   latency targets (default ${DEFAULT_SLO.ttftMs}, ${DEFAULT_SLO.meanGapMs}, ${DEFAULT_SLO.lastTokenMs})
  --timeout-ms N            give up on a reply after this long (default 60000)
  --suffix TEXT             added to every question, for example /no_think

cusp-bench compare A.json B.json [--min-pass 0.9] [--allow-multiple] [--json OUT.json]
cusp-bench report RUN.json
cusp-bench stub [--port 18181] [--no-cache] [--error-rate 0]
cusp-bench local [--out DIR]`;

const readRun = (path: string): Run => {
  const r = JSON.parse(readFileSync(path, "utf8")) as Run;
  if (r.v !== 1 || !Array.isArray(r.requests)) throw new Error(`${path} is not a run file`);
  return r;
};

function number(v: string | undefined, name: string, fallback: number): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} must be a number of at least 0`);
  return n;
}

async function cmdRun(args: string[]): Promise<number> {
  const s = { type: "string" } as const;
  const { values: f } = parseArgs({
    args,
    options: { url: s, model: s, out: s, target: s, "api-key-env": s, only: { ...s, multiple: true }, trace: s, window: s, cache: s, pin: { ...s, multiple: true }, name: s, "usd-per-hour": s, "metrics-url": s, "ttft-ms": s, "gap-ms": s, "last-ms": s, "timeout-ms": s, suffix: s },
  });
  if (!f.url || !f.model || !f.out) throw new Error("run needs --url, --model and --out");
  const kind = f.target ?? "engine";
  if (kind !== "engine" && kind !== "gateway") throw new Error("--target must be engine or gateway");
  const cache = (f.cache ?? "cold") as CacheMode;
  if (!CACHE_MODES.includes(cache)) throw new Error(`--cache must be one of ${CACHE_MODES.join(", ")}`);
  if (f.only?.length && kind !== "gateway") throw new Error("--only applies to --target gateway");
  const keyEnv = f["api-key-env"] ?? (kind === "gateway" ? "CUSP_API_KEY" : undefined);
  const apiKey = keyEnv ? process.env[keyEnv] : undefined;
  if (keyEnv && !apiKey) throw new Error(`set ${keyEnv} to the API key`);
  const pins = Object.fromEntries((f.pin ?? []).map((p) => {
    const i = p.indexOf("=");
    if (i < 1) throw new Error(`--pin ${p}: expected NAME=VALUE`);
    return [p.slice(0, i), p.slice(i + 1)];
  }));
  if (f.only?.length) pins.only = [...f.only].sort().join(",");
  let trace = loadTrace(f.trace ?? "burst");
  if (f.window) {
    const m = /^(\d+)-(\d+)$/.exec(f.window);
    if (!m) throw new Error("--window must look like 0-300");
    trace = sliceTrace(trace, Number(m[1]), Number(m[2]));
  }
  console.error(`${trace.name}: ${trace.requests.length} requests over ${trace.durationMs / 1000} s, ${cache} cache`);
  const r = await run({
    name: f.name ?? f.out.replace(/^.*[/\\]/, "").replace(/\.json$/, ""),
    trace,
    quality: loadQuality(),
    target: { kind, url: f.url, model: f.model, apiKey, only: f.only },
    cache,
    slo: { ttftMs: number(f["ttft-ms"], "ttft-ms", DEFAULT_SLO.ttftMs!), meanGapMs: number(f["gap-ms"], "gap-ms", DEFAULT_SLO.meanGapMs!), lastTokenMs: number(f["last-ms"], "last-ms", DEFAULT_SLO.lastTokenMs!) },
    timeoutMs: number(f["timeout-ms"], "timeout-ms", 60_000),
    suffix: f.suffix,
    pins,
    usdPerHour: f["usd-per-hour"] === undefined ? null : number(f["usd-per-hour"], "usd-per-hour", 0),
    metricsUrl: f["metrics-url"],
    onProgress: process.stderr.isTTY ? (d, n) => process.stderr.write(`\r${d}/${n}${d === n ? "\n" : ""}`) : undefined,
  });
  writeFileSync(f.out, JSON.stringify(r, null, 1));
  console.log(renderRun(r));
  return 0;
}

function cmdCompare(args: string[]): number {
  const { values: f, positionals: p } = parseArgs({ args, allowPositionals: true, options: { "min-pass": { type: "string" }, "allow-multiple": { type: "boolean" }, json: { type: "string" } } });
  if (p.length !== 2) throw new Error("compare needs two run files");
  const minPass = number(f["min-pass"], "min-pass", 0.9);
  if (minPass > 1) throw new Error("--min-pass is a share between 0 and 1");
  const c = compare(readRun(p[0]!), readRun(p[1]!), { minPass, allowMultiple: f["allow-multiple"] });
  if (f.json) writeFileSync(f.json, JSON.stringify(c, null, 1));
  console.log(renderComparison(c));
  return 0;
}

async function cmdStub(args: string[]): Promise<number> {
  const { values: f } = parseArgs({ args, options: { port: { type: "string" }, "no-cache": { type: "boolean" }, "error-rate": { type: "string" } } });
  const e = await new StubEngine(loadQuality(), { prefixCache: !f["no-cache"], errorRate: number(f["error-rate"], "error-rate", DEFAULT_STUB.errorRate) }).start(number(f.port, "port", 18181));
  console.log(`stub engine (not a model) at ${e.url}, model ${STUB_MODEL}`);
  await new Promise<void>((r) => process.once("SIGINT", () => r()));
  await e.stop();
  return 0;
}

async function cmdLocal(args: string[]): Promise<number> {
  const { values: f } = parseArgs({ args, options: { out: { type: "string" } } });
  const out = f.out ?? "out/local";
  const { ok, report } = await local(out);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  console.log(`${ok ? "all checks passed" : "some checks FAILED"}; report in ${out}/report.md`);
  return ok ? 0 : 1;
}

async function main([cmd, ...args]: string[]): Promise<number> {
  switch (cmd) {
    case "run":
      return cmdRun(args);
    case "compare":
      return cmdCompare(args);
    case "report":
      if (args.length !== 1) throw new Error("report needs one run file");
      console.log(renderRun(readRun(args[0]!)));
      return 0;
    case "stub":
      return cmdStub(args);
    case "local":
      return cmdLocal(args);
    case undefined:
    case "help":
    case "--help":
      console.log(HELP);
      return 0;
    default:
      throw new Error(`unknown command ${cmd}`);
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(e instanceof NotComparable ? `not comparable: ${e.message}` : `cusp-bench: ${e.message}`);
    process.exit(e instanceof NotComparable ? 2 : 1);
  },
);
