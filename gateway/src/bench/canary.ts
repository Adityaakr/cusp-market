/**
 * E2, widened (SUP 1916): can a cheap canary check tell an honest host from one serving a cheaper variant of the same
 * model? E2 tested a Q3 quant and a different model; this adds the subtle downgrades it left open: 8-bit weights
 * (Q8_0, and fp8 E4M3 simulated by fake-quantizing the reference weights; both need a BF16 reference) and a
 * quantized KV cache (q8_0, q4_0). Results and what has not been run yet: docs/measurements.md.
 *
 *   tsx src/bench/canary.ts --reference URL --candidate NAME=URL[@CONCURRENCY] ... --out FILE
 *     [--max-tokens 48] [--template-kwargs '{"enable_thinking":false}'] [--honest NAME,NAME] [--cache DIR]
 *
 * With --cache, each server's raw outputs are saved as DIR/<name>.json (the reference as "reference") and reused on
 * later runs, so the servers can be measured one at a time on a machine that cannot hold them all at once.
 *
 * Every server is OpenAI-compatible and returns logprobs. The reference runs each canary once, one at a time. Each
 * candidate runs the same canaries (greedy, `top_logprobs: 5`), with the given number in flight. Per canary:
 * - exact: the whole output equals the reference;
 * - prefix share: reference tokens matched before the first divergence, over the reference length;
 * - |delta logprob| of each matched token (the same token's logprob in both runs), which moves even when the argmax
 *   does not;
 * - whether the reference token is in the candidate's top 5 at the divergence.
 * It then evaluates two rules over k random canaries, from the observed per-canary rates (independence assumed):
 *   prefix rule: pass if at least 60% of the k canaries match at least half the reference tokens (E2's rule);
 *   logprob rule: fail a canary whose mean |delta logprob| on its matched prefix exceeds a threshold set between the
 *   honest candidates (named with --honest) and the rest; pass if at least 60% of canaries pass.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { flags, need } from "../shared/http";

export const CANARIES: string[] = [
  "List the first ten prime numbers, separated by commas.",
  "Explain in two sentences why the sky is blue.",
  "Write a Python function that reverses a string.",
  "Translate into German: The meeting is postponed until next Tuesday.",
  "What is the capital of Australia, and what is its population roughly?",
  "Summarise the plot of Romeo and Juliet in three sentences.",
  "Give three tips for writing clear technical documentation.",
  "Convert 72 degrees Fahrenheit to Celsius and show the formula.",
  "Write a haiku about a lighthouse in winter.",
  "What does the acronym HTTP stand for, and what is it used for?",
  "Describe how a binary search works.",
  "Name five animals that live in the Arctic.",
  "Write a SQL query that counts orders per customer.",
  "What is the difference between weather and climate?",
  "Give a short definition of entropy in thermodynamics.",
  "List the planets of the solar system in order from the Sun.",
  "Write a limerick about a cat who learned to code.",
  "Explain what a hash function is to a ten year old.",
  "What are the three primary colours of light?",
  "Write a JavaScript snippet that fetches JSON from a URL.",
  "Why do leaves change colour in autumn?",
  "Give the chemical formula of table salt and of water.",
  "Explain the rule of thirds in photography.",
  "What is 12 multiplied by 34? Show the working.",
];

interface Tok {
  token: string;
  logprob: number;
  top: { token: string; logprob: number }[];
}

async function run(url: string, prompt: string, maxTokens: number, kwargs: Record<string, unknown>): Promise<Tok[]> {
  const res = await fetch(`${url.replace(/\/+$/, "")}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: prompt }], temperature: 0, max_tokens: maxTokens, logprobs: true, top_logprobs: 5, chat_template_kwargs: kwargs, cache_prompt: false }),
  });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { choices: { logprobs?: { content?: { token: string; logprob: number; top_logprobs?: { token: string; logprob: number }[] }[] } }[] };
  const content = body.choices[0].logprobs?.content;
  if (!content) throw new Error(`${url}: no logprobs in the response`);
  return content.map((c) => ({ token: c.token, logprob: c.logprob, top: c.top_logprobs ?? [] }));
}

export interface CanaryResult {
  exact: boolean;
  prefixShare: number;
  matched: number;
  meanAbsDelta: number;
  deltas: number[];
  refInTop5AtDivergence: boolean | null;
}

export function compareRuns(ref: Tok[], cand: Tok[]): CanaryResult {
  let i = 0;
  const deltas: number[] = [];
  while (i < ref.length && i < cand.length && ref[i].token === cand[i].token) {
    deltas.push(Math.abs(ref[i].logprob - cand[i].logprob));
    i++;
  }
  const exact = i === ref.length && ref.length === cand.length;
  const atDiv = !exact && i < cand.length && i < ref.length ? cand[i].top.some((t) => t.token === ref[i].token) : null;
  return {
    exact,
    prefixShare: ref.length ? i / ref.length : 1,
    matched: i,
    meanAbsDelta: deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : 0,
    deltas,
    refInTop5AtDivergence: atDiv,
  };
}

function comb(n: number, k: number): number {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/** P(at least `need` successes in k trials with probability p). */
export function atLeast(k: number, p: number, needed: number): number {
  let s = 0;
  for (let j = needed; j <= k; j++) s += comb(k, j) * p ** j * (1 - p) ** (k - j);
  return s;
}

const quantile = (xs: number[], q: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

async function main(): Promise<void> {
  const f = flags();
  const argv = process.argv.slice(2);
  const candidates: { name: string; url: string; concurrency: number }[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== "--candidate") continue;
    const [name, rest] = argv[i + 1].split("=", 2);
    const [url, c] = rest.split("@");
    candidates.push({ name, url, concurrency: Number(c ?? 1) });
  }
  const reference = need(f, "reference");
  const maxTokens = Number(f["max-tokens"] ?? 48);
  const kwargs = f["template-kwargs"] ? (JSON.parse(f["template-kwargs"]) as Record<string, unknown>) : {};
  const honest = new Set((f.honest ?? "").split(",").filter(Boolean));

  const cacheDir = f.cache;
  const cached = async (name: string, url: string, fetchAll: () => Promise<Tok[][]>): Promise<{ runs: Tok[][]; wallS: number }> => {
    const file = cacheDir ? join(cacheDir, `${name}.json`) : null;
    if (file && existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { url: string; maxTokens: number; kwargs: unknown; canaries: string[]; wallS: number; runs: Tok[][] };
      const same = saved.maxTokens === maxTokens && JSON.stringify(saved.kwargs) === JSON.stringify(kwargs) && JSON.stringify(saved.canaries) === JSON.stringify(CANARIES);
      if (!same) throw new Error(`${file} was recorded with other settings: remove it to re-run ${name}`);
      console.log(`${name}: from ${file} (recorded from ${saved.url})`);
      return { runs: saved.runs, wallS: saved.wallS };
    }
    const t = performance.now();
    const runs = await fetchAll();
    const wallS = (performance.now() - t) / 1000;
    if (file) {
      mkdirSync(cacheDir!, { recursive: true });
      writeFileSync(file, JSON.stringify({ url, maxTokens, kwargs, canaries: CANARIES, wallS, runs }));
    }
    return { runs, wallS };
  };

  const r0 = await cached("reference", reference, async () => {
    const all: Tok[][] = [];
    for (const p of CANARIES) all.push(await run(reference, p, maxTokens, kwargs));
    return all;
  });
  const ref = r0.runs;
  console.log(`reference: ${CANARIES.length} canaries in ${r0.wallS.toFixed(1)} s`);

  const out = [];
  for (const c of candidates) {
    const { runs, wallS } = await cached(c.name, c.url, async () => {
      const all: Tok[][] = new Array(CANARIES.length);
      let next = 0;
      await Promise.all(
        Array.from({ length: c.concurrency }, async () => {
          while (next < CANARIES.length) {
            const i = next++;
            all[i] = await run(c.url, CANARIES[i], maxTokens, kwargs);
          }
        }),
      );
      return all;
    });
    const per = runs.map((r, i) => compareRuns(ref[i], r));
    const allDeltas = per.flatMap((p) => p.deltas);
    const divergent = per.filter((p) => p.refInTop5AtDivergence !== null);
    const row = {
      name: c.name,
      url: c.url,
      concurrency: c.concurrency,
      honest: honest.has(c.name),
      exact: per.filter((p) => p.exact).length,
      meanPrefixShare: per.reduce((a, p) => a + p.prefixShare, 0) / per.length,
      halfMatched: per.filter((p) => p.prefixShare >= 0.5).length,
      meanAbsDelta: allDeltas.reduce((a, b) => a + b, 0) / (allDeltas.length || 1),
      p95AbsDelta: quantile(allDeltas, 0.95),
      perCanaryMeanAbsDelta: per.map((p) => p.meanAbsDelta),
      refInTop5AtDivergence: `${divergent.filter((p) => p.refInTop5AtDivergence).length}/${divergent.length}`,
      wallS,
    };
    out.push(row);
    console.log(
      `${c.name.padEnd(28)} exact ${String(row.exact).padStart(2)}/${CANARIES.length}  prefix ${row.meanPrefixShare.toFixed(3)}  half-matched ${String(row.halfMatched).padStart(2)}/${CANARIES.length}  ` +
        `|dlogp| ${row.meanAbsDelta.toFixed(4)} (p95 ${row.p95AbsDelta.toFixed(4)})  top5@div ${row.refInTop5AtDivergence}  ${row.wallS.toFixed(1)} s`,
    );
  }

  // Rules over k canaries.
  const ks = [5, 10, 20];
  const rule = (k: number) => Math.ceil(0.6 * k);
  const prefixRule = out.map((r) => {
    const p = r.halfMatched / CANARIES.length;
    return { name: r.name, honest: r.honest, perCanaryPass: p, byK: Object.fromEntries(ks.map((k) => [k, r.honest ? 1 - atLeast(k, p, rule(k)) : atLeast(k, p, rule(k))])) };
  });
  // Logprob rule: a threshold on a canary's mean |delta logprob|, placed at the largest per-canary value any honest
  // candidate showed (so honest hosts pass every canary as observed); report how often each other candidate's canaries
  // fall at or under it.
  const honestMax = Math.max(0, ...out.filter((r) => r.honest).flatMap((r) => r.perCanaryMeanAbsDelta));
  const logprobRule = out.map((r) => {
    const p = r.perCanaryMeanAbsDelta.filter((d) => d <= honestMax).length / CANARIES.length;
    return { name: r.name, honest: r.honest, threshold: honestMax, perCanaryPass: p, byK: Object.fromEntries(ks.map((k) => [k, r.honest ? 1 - atLeast(k, p, rule(k)) : atLeast(k, p, rule(k))])) };
  });
  writeFileSync(
    need(f, "out"),
    JSON.stringify({ reference, maxTokens, canaries: CANARIES.length, templateKwargs: kwargs, candidates: out, rules: { note: "byK: honest rows give P(wrongly failed), others P(wrongly passed)", prefixRule, logprobRule } }, null, 2),
  );
  console.log(`logprob threshold (largest honest per-canary mean |dlogp|): ${honestMax.toFixed(4)}`);
  for (const r of logprobRule) console.log(`  ${r.name.padEnd(28)} canaries under threshold ${(r.perCanaryPass * CANARIES.length).toFixed(0)}/${CANARIES.length}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
