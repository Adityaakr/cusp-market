/**
 * E3, widened: does the gateway's own metering (pinned Hugging Face tokenizer, the model's own chat template, the
 * prefix-cache counter) agree with what a real inference engine reports?
 *
 *   tsx src/bench/metering-e3.ts --server http://127.0.0.1:28511 --catalogue registry/launch-catalogue.json \
 *     --slug qwen3-8b --cache DIR --out FILE [--template-kwargs '{"enable_thinking":false}'] [--block 1]
 *
 * Sends single-turn prompts (some cut by max_tokens) and multi-turn conversations whose prompts extend each other, at
 * temperature 0, one at a time. For each request it records the engine's usage (prompt, completion, cached) next to
 * the gateway's counts and what `meter()` would bill, and summarises the differences.
 */
import { readFileSync, writeFileSync } from "node:fs";

import { flags, need } from "../shared/http";
import { HubClient } from "../registry/hub";
import type { ModelManifest } from "../registry/manifest";
import { meter } from "../metering/meter";
import { PrefixCache } from "../metering/prefix-cache";
import { loadPinnedTokenizer, type ChatMessage } from "../metering/tokenizer";

const SINGLE: { prompt: string; max: number }[] = [
  { prompt: "Name three uses of a forward contract.", max: 96 },
  { prompt: "Write a haiku about GPUs.", max: 64 },
  { prompt: "What is 17 * 23? Reply with the number only.", max: 16 },
  { prompt: "Translate to French: The market clears at a uniform price.", max: 48 },
  { prompt: "Write a TypeScript function that sums an array of numbers.", max: 128 },
  { prompt: "List the planets of the solar system, comma separated.", max: 64 },
  { prompt: "Explain prefix caching in one sentence.", max: 64 },
  { prompt: "用一句话解释什么是推理。", max: 64 },
  { prompt: "Return the JSON object {\"ok\": true} and nothing else.", max: 32 },
  { prompt: "Count from 1 to 50, separated by spaces.", max: 24 },
  { prompt: "Write a long story about a lighthouse keeper.", max: 40 },
  { prompt: "Describe the color blue to someone who cannot see.", max: 30 },
];

const CONVERSATIONS: string[][] = [
  [
    "I run a small GPU cluster. Give me one tip to raise utilisation.",
    "Why does that help?",
    "How would I measure it?",
    "Summarise our discussion in one line.",
  ],
  [
    "You are helping me price inference. Input is $0.10 per million tokens and output is $0.30. What does 2M input and 1M output cost?",
    "And if half the input was cached at $0.01 per million?",
    "Show the arithmetic.",
  ],
];

interface Row {
  kind: "single" | "turn";
  conversation?: number;
  turn?: number;
  finish: string;
  engine: { prompt: number; completion: number; cached: number | null };
  gateway: { prompt: number; completion: number; cached: number };
  billed: { prompt: number; cachedPrompt: number; completion: number };
  flags: string[];
}

async function main(): Promise<void> {
  const f = flags();
  const server = need(f, "server");
  const cat = JSON.parse(readFileSync(need(f, "catalogue"), "utf8")) as { models: { slug: string; manifest?: ModelManifest }[] };
  const m = cat.models.find((x) => x.slug === need(f, "slug"))?.manifest;
  if (!m) throw new Error(`no manifest for ${f.slug}`);
  const tok = await loadPinnedTokenizer(new HubClient(), m, need(f, "cache"));
  const kwargs = f["template-kwargs"] ? (JSON.parse(f["template-kwargs"]) as Record<string, unknown>) : {};
  // llama.cpp reuses any matching prefix of a slot's previous prompt: the block size is one token.
  const cache = new PrefixCache({ blockTokens: Number(f.block ?? 1), minCachedTokens: 0, ttlMs: 3_600_000, refreshOnHit: true, maxBlocksPerScope: 1 << 20 });
  const rows: Row[] = [];

  async function ask(messages: ChatMessage[], max: number, scope: string): Promise<{ content: string; row: Omit<Row, "kind"> }> {
    const res = await fetch(`${server}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages, temperature: 0, max_tokens: max, chat_template_kwargs: kwargs, cache_prompt: true }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as {
      choices: { finish_reason: string; message: { content: string; reasoning_content?: string } }[];
      usage: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens?: number } };
    };
    const c = body.choices[0];
    const promptIds = tok.promptIds(messages, kwargs);
    const gw = { prompt: promptIds.length, completion: tok.count((c.message.reasoning_content ?? "") + c.message.content), cached: cache.observe(scope, promptIds) };
    const engine = { prompt: body.usage.prompt_tokens, completion: body.usage.completion_tokens, cached: body.usage.prompt_tokens_details?.cached_tokens ?? null };
    const r = meter({ prompt: engine.prompt, completion: engine.completion, cachedPrompt: engine.cached ?? undefined }, { prompt: gw.prompt, completion: gw.completion, cachedPrompt: gw.cached }, c.finish_reason);
    return { content: c.message.content, row: { finish: c.finish_reason, engine, gateway: gw, billed: r.billed, flags: r.flags } };
  }

  for (const s of SINGLE) {
    // A fresh scope per single prompt, and a nonce-free prompt: the engine may still hit its own slot cache on the
    // shared template prefix, which the gateway's per-scope counter deliberately does not credit.
    const { row } = await ask([{ role: "user", content: s.prompt }], s.max, `single-${rows.length}`);
    rows.push({ kind: "single", ...row });
    console.log(`single  ${row.finish.padEnd(6)} engine ${row.engine.prompt}+${row.engine.completion} (cached ${row.engine.cached})  gateway ${row.gateway.prompt}+${row.gateway.completion}  flags ${row.flags.join(",") || "-"}`);
  }
  for (const [ci, turns] of CONVERSATIONS.entries()) {
    const history: ChatMessage[] = [];
    for (const [ti, text] of turns.entries()) {
      history.push({ role: "user", content: text });
      const { content, row } = await ask([...history], 96, `conv-${ci}`);
      history.push({ role: "assistant", content });
      rows.push({ kind: "turn", conversation: ci, turn: ti, ...row });
      console.log(`conv ${ci}.${ti} ${row.finish.padEnd(6)} engine ${row.engine.prompt}+${row.engine.completion} (cached ${row.engine.cached})  gateway ${row.gateway.prompt}+${row.gateway.completion} (cached ${row.gateway.cached})  flags ${row.flags.join(",") || "-"}`);
    }
  }

  const d = (a: number, b: number) => a - b;
  const promptDiffs = rows.map((r) => d(r.engine.prompt, r.gateway.prompt));
  const complDiffs = rows.map((r) => d(r.engine.completion, r.gateway.completion));
  const tally = (xs: number[]) => Object.fromEntries([...new Set(xs)].sort((a, b) => a - b).map((v) => [String(v), xs.filter((x) => x === v).length]));
  const turns = rows.filter((r) => r.kind === "turn" && r.turn! > 0);
  const summary = {
    model: `${m.repo}@${m.commit}`,
    tokenizerManifestRoot: m.manifestRoot,
    server,
    requests: rows.length,
    promptEngineMinusGateway: tally(promptDiffs),
    completionEngineMinusGateway: { stop: tally(rows.filter((r) => r.finish !== "length").map((r) => d(r.engine.completion, r.gateway.completion))), length: tally(rows.filter((r) => r.finish === "length").map((r) => d(r.engine.completion, r.gateway.completion))) },
    billedEqualsEngine: rows.filter((r) => r.billed.prompt === r.engine.prompt && r.billed.completion === r.engine.completion).length,
    flagged: rows.filter((r) => r.flags.some((x) => x.endsWith("inflated"))).length,
    cacheOnLaterTurns: turns.map((r) => ({ engine: r.engine.cached, gateway: r.gateway.cached, prompt: r.gateway.prompt })),
    rows,
  };
  writeFileSync(need(f, "out"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ...summary, rows: undefined }, null, 2));
  void complDiffs;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
