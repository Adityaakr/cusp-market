/**
 * Per-model throughput benchmark (SUP 3.4: "run one throughput benchmark per launch model" before seeding).
 *
 *   tsx src/bench/throughput.ts --server URL --catalogue registry/launch-catalogue.json --slug SLUG --cache DIR \
 *     --out FILE [--model NAME] [--input-tokens 768] [--output-tokens 256] [--concurrency 1,2,4,8,16]
 *     [--requests 32] [--template-kwargs JSON] [--api-key-env VAR]
 *     [--node-cost-hour 24.64] [--price-in 0.098] [--price-out 0.294]
 *
 * Works against any OpenAI-compatible server that streams usage (vLLM, SGLang, llama.cpp's llama-server). For each
 * concurrency level it runs a closed loop of `--requests` streamed chat completions, each with a distinct prompt of
 * exactly `--input-tokens` prompt tokens (counted with the model's pinned tokenizer and chat template, then checked
 * against the server's usage) and exactly `--output-tokens` completion tokens (`ignore_eos`). It records:
 * - TTFT: request sent to first streamed token;
 * - TPOT: (last token - first token) / (completion tokens - 1), per request;
 * - aggregate output and total (input + output) tokens/s over the level's wall time.
 *
 * Economics (SUP 3.4): the blended price per token at the 3:1 input:output mix the workload uses, and the sustained
 * total tokens/s a node costing `--node-cost-hour` must sell, around the clock, to break even at that price. The
 * defaults are SUP's: an 8xH100 TEE node at $24.64/h against DeepInfra's DeepSeek V4.1 Flash 1017 price, which gives
 * about 46,600 tokens/s. The report states the measured peak as a share of that.
 */
import { cpus, totalmem, platform, release } from "node:os";
import { readFileSync, writeFileSync } from "node:fs";

import { HubClient } from "../registry/hub";
import type { ModelManifest } from "../registry/manifest";
import { loadPinnedTokenizer, type PinnedTokenizer } from "../metering/tokenizer";
import { flags, need } from "../shared/http";

export const HOURS_PER_MONTH = 730;

export interface Economics {
  nodeCostPerHour: number;
  priceInPerM: number;
  priceOutPerM: number;
  inputShare: number;
  blendedPerM: number;
  breakEvenTokensPerSecond: number;
  monthlyCost: number;
}

/** SUP 3.4's arithmetic: cost per hour / 3600 / blended price per token. */
export function economics(nodeCostPerHour: number, priceInPerM: number, priceOutPerM: number, inputShare = 0.75): Economics {
  const blendedPerM = inputShare * priceInPerM + (1 - inputShare) * priceOutPerM;
  return {
    nodeCostPerHour,
    priceInPerM,
    priceOutPerM,
    inputShare,
    blendedPerM,
    breakEvenTokensPerSecond: nodeCostPerHour / 3600 / (blendedPerM / 1e6),
    monthlyCost: nodeCostPerHour * HOURS_PER_MONTH,
  };
}

export function percentile(xs: number[], p: number): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i];
}

const stats = (xs: number[]) => ({ p50: percentile(xs, 50), p90: percentile(xs, 90), p99: percentile(xs, 99), mean: xs.reduce((a, b) => a + b, 0) / (xs.length || 1) });

const FILLER =
  "The forward market for inference lets providers sell capacity before they serve it. A buyer commits to a block of tokens for a delivery month; the provider posts a bond against the throughput it promises; the auction clears at a uniform price. ";

/** A user message whose rendered prompt is exactly `target` tokens: a unique request header, then filler trimmed by tokens. */
export function promptOfLength(tok: PinnedTokenizer, target: number, nonce: number, kwargs: Record<string, unknown> = {}): string {
  const head = `Request ${nonce}. Summarise the following text in your own words.\n\n`;
  const fillerIds = tok.encode(FILLER.repeat(Math.ceil((target * 2) / 40) + 4));
  const count = (k: number) => tok.promptIds([{ role: "user", content: head + tok.decode(fillerIds.slice(0, k)) }], kwargs).length;
  let lo = 0;
  let hi = fillerIds.length;
  if (count(0) > target) throw new Error(`template overhead alone exceeds ${target} tokens`);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (count(mid) <= target) lo = mid;
    else hi = mid - 1;
  }
  // Token boundaries can shift by one when decoded text is re-encoded; walk to the exact length if possible.
  for (let k = lo; k <= Math.min(fillerIds.length, lo + 8); k++) if (count(k) === target) return head + tok.decode(fillerIds.slice(0, k));
  for (let k = lo; k >= Math.max(0, lo - 8); k--) if (count(k) === target) return head + tok.decode(fillerIds.slice(0, k));
  return head + tok.decode(fillerIds.slice(0, lo));
}

interface Sample {
  ok: boolean;
  error?: string;
  ttftMs: number;
  tpotMs: number;
  e2eMs: number;
  promptTokens: number;
  completionTokens: number;
}

async function streamOnce(server: string, headers: Record<string, string>, body: Record<string, unknown>): Promise<Sample> {
  const t0 = performance.now();
  let first = 0;
  let last = 0;
  let usage: { prompt_tokens: number; completion_tokens: number } | undefined;
  try {
    const res = await fetch(`${server}/v1/chat/completions`, { method: "POST", headers, body: JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } }) });
    if (!res.ok || !res.body) return { ok: false, error: `HTTP ${res.status} ${await res.text()}`, ttftMs: NaN, tpotMs: NaN, e2eMs: NaN, promptTokens: 0, completionTokens: 0 };
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        const ev = JSON.parse(data) as { choices?: { delta?: { content?: string; reasoning_content?: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
        const d = ev.choices?.[0]?.delta;
        if (d && (d.content || d.reasoning_content)) {
          const now = performance.now();
          if (!first) first = now;
          last = now;
        }
        if (ev.usage) usage = ev.usage;
      }
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message, ttftMs: NaN, tpotMs: NaN, e2eMs: NaN, promptTokens: 0, completionTokens: 0 };
  }
  const end = performance.now();
  if (!usage) return { ok: false, error: "no usage in stream (stream_options.include_usage unsupported?)", ttftMs: NaN, tpotMs: NaN, e2eMs: end - t0, promptTokens: 0, completionTokens: 0 };
  return {
    ok: true,
    ttftMs: first - t0,
    tpotMs: usage.completion_tokens > 1 ? (last - first) / (usage.completion_tokens - 1) : NaN,
    e2eMs: end - t0,
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
  };
}

async function main(): Promise<void> {
  const f = flags();
  const server = need(f, "server").replace(/\/+$/, "");
  const cat = JSON.parse(readFileSync(need(f, "catalogue"), "utf8")) as { models: { slug: string; manifest?: ModelManifest }[] };
  const slug = need(f, "slug");
  const m = cat.models.find((x) => x.slug === slug)?.manifest;
  if (!m) throw new Error(`no manifest for ${slug}`);
  const tok = await loadPinnedTokenizer(new HubClient(), m, need(f, "cache"));
  const kwargs = f["template-kwargs"] ? (JSON.parse(f["template-kwargs"]) as Record<string, unknown>) : {};
  const inputTokens = Number(f["input-tokens"] ?? 768);
  const outputTokens = Number(f["output-tokens"] ?? 256);
  const levels = (f.concurrency ?? "1,2,4,8,16").split(",").map(Number);
  const requests = Number(f.requests ?? 32);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (f["api-key-env"]) headers.authorization = `Bearer ${process.env[f["api-key-env"]] ?? ""}`;
  const econ = economics(Number(f["node-cost-hour"] ?? 24.64), Number(f["price-in"] ?? 0.098), Number(f["price-out"] ?? 0.294), inputTokens / (inputTokens + outputTokens));

  let nonce = 0;
  const makeBody = () => ({
    model: f.model ?? slug,
    messages: [{ role: "user", content: promptOfLength(tok, inputTokens, nonce++, kwargs) }],
    max_tokens: outputTokens,
    temperature: 0,
    ignore_eos: true,
    chat_template_kwargs: kwargs,
  });
  // Warm-up (not recorded): loads weights and compiles kernels.
  await streamOnce(server, headers, { ...makeBody(), max_tokens: 8 });

  const results = [];
  for (const c of levels) {
    const bodies = Array.from({ length: requests }, makeBody);
    const samples: Sample[] = [];
    let next = 0;
    const t0 = performance.now();
    await Promise.all(
      Array.from({ length: c }, async () => {
        while (next < bodies.length) samples.push(await streamOnce(server, headers, bodies[next++]));
      }),
    );
    const wallS = (performance.now() - t0) / 1000;
    const ok = samples.filter((s) => s.ok);
    const outTok = ok.reduce((a, s) => a + s.completionTokens, 0);
    const inTok = ok.reduce((a, s) => a + s.promptTokens, 0);
    const level = {
      concurrency: c,
      requests,
      failed: samples.length - ok.length,
      errors: [...new Set(samples.filter((s) => !s.ok).map((s) => s.error))].slice(0, 3),
      exactLengths: ok.every((s) => s.promptTokens === inputTokens && s.completionTokens === outputTokens),
      wallS,
      outputTokensPerS: outTok / wallS,
      totalTokensPerS: (outTok + inTok) / wallS,
      ttftMs: stats(ok.map((s) => s.ttftMs)),
      tpotMs: stats(ok.map((s) => s.tpotMs)),
      e2eMs: stats(ok.map((s) => s.e2eMs)),
    };
    results.push(level);
    console.log(
      `c=${String(c).padStart(3)}  out ${level.outputTokensPerS.toFixed(1).padStart(8)} tok/s  total ${level.totalTokensPerS.toFixed(1).padStart(9)} tok/s  ` +
        `TTFT p50 ${level.ttftMs.p50.toFixed(0)} ms  TPOT p50 ${level.tpotMs.p50.toFixed(1)} ms  failed ${level.failed}${level.exactLengths ? "" : "  (lengths differ from target)"}`,
    );
  }
  const peak = Math.max(...results.map((r) => r.totalTokensPerS));
  const report = {
    model: `${m.repo}@${m.commit}`,
    server,
    serverInfo: await serverInfo(server, headers),
    machine: { platform: `${platform()} ${release()}`, cpu: cpus()[0]?.model, cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30) },
    workload: { inputTokens, outputTokens, requestsPerLevel: requests, temperature: 0, ignoreEos: true, distinctPrompts: true },
    levels: results,
    economics: { ...econ, peakTotalTokensPerS: peak, shareOfBreakEven: peak / econ.breakEvenTokensPerSecond },
  };
  writeFileSync(need(f, "out"), JSON.stringify(report, null, 2));
  console.log(`peak ${peak.toFixed(1)} total tok/s = ${((100 * peak) / econ.breakEvenTokensPerSecond).toFixed(3)}% of the ${econ.breakEvenTokensPerSecond.toFixed(0)} tok/s break-even for a $${econ.nodeCostPerHour}/h node at $${econ.blendedPerM.toFixed(3)}/M blended`);
}

async function serverInfo(server: string, headers: Record<string, string>): Promise<unknown> {
  for (const path of ["/props", "/version", "/v1/models"]) {
    try {
      const r = await fetch(`${server}${path}`, { headers });
      if (r.ok) {
        const j = (await r.json()) as Record<string, unknown>;
        if (path === "/props") return { engine: "llama.cpp", build: j.build_info, model: j.model_path, n_ctx: (j.default_generation_settings as Record<string, unknown> | undefined)?.n_ctx, slots: j.total_slots };
        return { path, body: j };
      }
    } catch {
      /* try the next */
    }
  }
  return null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
