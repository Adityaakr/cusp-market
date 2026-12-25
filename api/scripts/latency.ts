/**
 * How long the gateway takes before a request reaches its node, step by step, against a running gateway: short streamed
 * requests, one at a time, with the `Server-Timing` header of each (src/spans.ts) beside what this client saw.
 *
 *   CUSP_API_KEY=cusp_sk_... npx tsx scripts/latency.ts https://api.cusp.fi
 *   ... scripts/latency.ts <base> --n 20 --gap 500 --model openai/gpt-oss-20b --out result.json
 *
 * `--gap` is the pause between requests in ms: under a second the gateway's caches are warm, over 30 s they are not.
 * Requests are marked internal, so they stay out of the public speed figures (src/traffic.ts).
 */
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1]! : fallback);
const base = (args[0]?.startsWith("http") ? args[0] : "https://api.cusp.fi").replace(/\/$/, "");
const n = Number(opt("n", "20"));
const gap = Number(opt("gap", "500"));
const model = opt("model", "openai/gpt-oss-20b");
const out = opt("out", "");
const key = process.env.CUSP_API_KEY;
if (!key) throw new Error("set CUSP_API_KEY");

const quantile = (xs: number[], q: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))]! : NaN);

interface Sample {
  at: number;
  requestId: string | null;
  /** The gateway's spans by name (a step that ran twice is added up); `gateway` is the whole. */
  spans: Record<string, number>;
  /** This client's clock: request sent to response headers, and to the first token. */
  headersMs: number;
  firstTokenMs: number | null;
}

async function once(): Promise<Sample> {
  const t0 = performance.now();
  const r = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-cusp-traffic": "internal" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "Say hi." }], stream: true, max_tokens: 16, fallbacks: false }),
  });
  const headersMs = Math.round(performance.now() - t0);
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
  let firstTokenMs: number | null = null;
  const dec = new TextDecoder();
  let seen = "";
  for await (const chunk of r.body!) {
    seen += dec.decode(chunk as Uint8Array, { stream: true });
    if (firstTokenMs === null && /"(content|reasoning|reasoning_content)":"[^"]/.test(seen)) firstTokenMs = Math.round(performance.now() - t0);
  }
  const spans: Record<string, number> = {};
  for (const m of (r.headers.get("server-timing") ?? "").matchAll(/([a-z_]+);dur=(\d+)/g)) spans[m[1]!] = (spans[m[1]!] ?? 0) + Number(m[2]);
  return { at: Date.now(), requestId: r.headers.get("cusp-request-id"), spans, headersMs, firstTokenMs };
}

const samples: Sample[] = [];
let failed = 0;
for (let i = 0; i < n; i++) {
  if (i) await new Promise((r) => setTimeout(r, gap));
  await once().then((s) => samples.push(s), (e: Error) => (failed++, console.error(e.message)));
}
const names = [...new Set(samples.flatMap((s) => Object.keys(s.spans)))];
const row = (name: string, xs: number[]) => console.log(`${name.padEnd(16)} n=${String(xs.length).padEnd(3)} p50 ${String(quantile(xs, 0.5)).padStart(5)}  p90 ${String(quantile(xs, 0.9)).padStart(5)}  max ${String(Math.max(...xs)).padStart(5)} ms`);
console.log(`${base} ${model}: ${samples.length} answered, ${failed} failed, ${gap} ms apart`);
for (const name of names) row(name, samples.flatMap((s) => (name in s.spans ? [s.spans[name]!] : [])));
row("client headers", samples.map((s) => s.headersMs));
row("client 1st token", samples.flatMap((s) => (s.firstTokenMs === null ? [] : [s.firstTokenMs])));
if (out) writeFileSync(out, JSON.stringify({ base, model, gap, samples }, null, 1));
if (failed) process.exit(1);
