/**
 * The whole harness on one machine with the stub engine: what CI runs. It checks that the harness, the node and the
 * gateway work together and that the reports say what happened. It sets no speed target, because shared CI machines
 * are noisy and the stub's speed means nothing.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Target } from "./client";
import { compare, NotComparable, renderComparison } from "./compare";
import { DEFAULT_SLO } from "./metrics";
import { loadQuality } from "./quality";
import { renderRun } from "./report";
import { run, type Run } from "./run";
import { LOCAL_MODEL, startStack } from "./stack";
import { DEFAULT_STUB, STUB_MODEL, StubEngine, type StubOptions } from "./stub-engine";
import { loadTrace, type CacheMode } from "./trace";

export async function local(outDir: string, log: (s: string) => void = console.log): Promise<{ ok: boolean; report: string }> {
  mkdirSync(outDir, { recursive: true });
  const quality = loadQuality();
  const trace = loadTrace("smoke");
  const checks: { name: string; ok: boolean; detail: string }[] = [];
  const check = (name: string, ok: boolean, detail = "") => {
    checks.push({ name, ok, detail });
    log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  };
  const sections: string[] = [];
  // Slow enough that reading a document dominates the first token, as it does on real hardware.
  const base: Partial<StubOptions> = { prefillTps: 10_000 };
  const pinsOf = (o: Partial<StubOptions>) => ({ engine: "cusp-bench stub", hardware: "none (simulated)", ...Object.fromEntries(Object.entries({ ...DEFAULT_STUB, ...o }).map(([k, v]) => [k, String(v)])) });
  const go = async (name: string, target: Target, cache: CacheMode, engine: StubEngine, stub: Partial<StubOptions>): Promise<Run> => {
    const r = await run({ name, trace, quality, target, cache, slo: DEFAULT_SLO, timeoutMs: 20_000, pins: pinsOf(stub), usdPerHour: 1, metricsUrl: `${engine.url}/metrics` });
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify(r, null, 1));
    return r;
  };

  const direct = (e: StubEngine): Target => ({ kind: "engine", url: e.url, model: STUB_MODEL });
  const share = (r: Run) => r.summary.tokens.cachedShare ?? -1;
  const finished = (r: Run) => check(`${r.name}: every request finished`, r.summary.outcomes.ok === trace.requests.length, `${r.summary.outcomes.ok} of ${trace.requests.length}`);

  // Each replay has an engine of its own, so they can run side by side: the stub and the harness are idle most of the time.
  const onOwnEngine = async (name: string, cache: CacheMode, stub: Partial<StubOptions>): Promise<Run> => {
    const e = await new StubEngine(quality, stub).start();
    try {
      return await go(name, direct(e), cache, e, stub);
    } finally {
      await e.stop();
    }
  };
  const engineRuns = () =>
    Promise.all([
      onOwnEngine("engine-cold", "cold", base),
      onOwnEngine("engine-warm", "warm", base),
      onOwnEngine("engine-no-reuse", "none", base),
      onOwnEngine("engine-cache-off", "cold", { ...base, prefixCache: false }),
      onOwnEngine("engine-wrong-answers", "cold", { ...base, errorRate: 0.4 }),
    ]);

  // Both replays go through one gateway at once, each on nodes of its own, so neither fills the other's cache.
  const gatewayRuns = async (): Promise<[Run, Run]> => {
    const engines = await Promise.all([1, 2, 3].map(() => new StubEngine(quality, base).start()));
    try {
      const stack = await startStack(engines.map((e, i) => ({ name: `bench-node-${i + 1}`, engineUrl: e.url, engineModel: STUB_MODEL, capacity: 32 })));
      try {
        const gateway: Target = { kind: "gateway", url: stack.url, model: LOCAL_MODEL.id, apiKey: stack.apiKey };
        return await Promise.all([
          go("gateway-one-node", { ...gateway, only: ["bench-node-1"] }, "warm", engines[0]!, base),
          go("gateway-two-nodes", { ...gateway, only: ["bench-node-2", "bench-node-3"] }, "cold", engines[1]!, base),
        ]);
      } finally {
        await stack.stop();
      }
    } finally {
      await Promise.all(engines.map((e) => e.stop()));
    }
  };

  log("replaying against the stub engine, and through a local gateway with three nodes");
  const results = await Promise.allSettled([engineRuns(), gatewayRuns()]);
  for (const r of results) if (r.status === "rejected") throw r.reason;
  const [cold, warm, none, off, bad] = (results[0] as PromiseFulfilledResult<Run[]>).value as [Run, Run, Run, Run, Run];
  const [one, two] = (results[1] as PromiseFulfilledResult<[Run, Run]>).value;

  for (const r of [cold, warm, none, off, bad, one, two]) finished(r);
  check("a right answer is graded right", cold.summary.correct === trace.requests.length, `${cold.summary.correct} correct`);
  check("wrong answers lower goodput", bad.summary.correct < cold.summary.correct, `${bad.summary.correct} correct`);
  check("cache modes are distinct", share(warm) > share(cold) && share(cold) > share(none) && share(off) === 0, [warm, cold, none, off].map((r) => `${r.name} ${(100 * share(r)).toFixed(1)}%`).join(", "));
  check("reading less makes the first token earlier", warm.summary.ttftMs.mean! < none.summary.ttftMs.mean!, `mean ${warm.summary.ttftMs.mean!.toFixed(0)} ms against ${none.summary.ttftMs.mean!.toFixed(0)} ms`);

  const c1 = compare(off, cold);
  check("a comparison names the one change", c1.changes.length === 1 && c1.changes[0]!.field === "prefixCache");
  const c2 = compare(cold, bad);
  check("a set-up that misses the pass target loses", c2.verdict === "a", c2.reason);
  check("runs on different traffic are refused", refuses(() => compare(cold, warm)));

  for (const r of [one, two]) {
    check(`${r.name}: every receipt passes its checks`, r.summary.receipts?.checked === trace.requests.length && r.summary.receipts.ok === r.summary.receipts.checked, `${r.summary.receipts?.ok ?? 0} of ${r.summary.receipts?.checked ?? 0}`);
    check(`${r.name}: the gateway timed every reply`, r.requests.every((x) => x.gateway?.ttftMs != null));
    // Both nodes and the gateway run here, so their clocks agree; 5 ms covers rounding.
    check(`${r.name}: the first token reaches the node, the gateway and the buyer in that order`, r.requests.every((x) => x.node.ttftMs! <= x.gateway!.ttftMs! + 5 && x.gateway!.ttftMs! <= x.client.ttftMs! + 5));
    check(`${r.name}: every reply was billed`, r.requests.every((x) => BigInt(x.billedMicro ?? "0") > 0n));
  }
  const served = (r: Run) => new Set(r.requests.map((x) => x.provider));
  check("the provider filter holds", served(one).size === 1 && ![...served(one)].some((p) => served(two).has(p)));
  check("both allowed nodes were used", served(two).size === 2);
  check("cached tokens reach the buyer's receipt", (one.summary.tokens.cached ?? 0) > 0, `${one.summary.tokens.cached} tokens`);
  sections.push(renderComparison(c1), renderComparison(c2), ...[cold, warm, none, off, bad, one, two].map(renderRun));

  const ok = checks.every((c) => c.ok);
  const report = [
    "# cusp-bench on the stub engine",
    "",
    "The stub is not a language model. This run checks the harness, the node and the gateway; it measures no real speed.",
    "",
    "| Check | Result | |",
    "|---|---|---|",
    ...checks.map((c) => `| ${c.name} | ${c.ok ? "ok" : "**failed**"} | ${c.detail} |`),
    "",
    ...sections,
  ].join("\n");
  writeFileSync(join(outDir, "report.md"), report);
  return { ok, report };
}

function refuses(f: () => unknown): boolean {
  try {
    f();
    return false;
  } catch (e) {
    return e instanceof NotComparable;
  }
}
