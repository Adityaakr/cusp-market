/**
 * Generate a manifest's stored reference answers (src/canary/stored.ts) from an engine that serves its pinned weights,
 * for example `llama-server -m Qwen3-8B-Q4_K_M.gguf --jinja --reasoning-format deepseek -np 4`. Check the weights'
 * SHA-256 against the manifest first. Do not publish the output: a node that had it could replay it.
 *
 *   npx tsx scripts/build-references.ts --engine URL --name "llama.cpp b11669, Metal" --model qwen/qwen3-8b --manifest ROOT --out FILE [--prompts 48] [--parallel 4]
 */
import { writeFileSync } from "node:fs";

import { judgeCase, TOOL_CASES, TOOL_MAX_TOKENS, TOOLS } from "../src/admission/tools";
import { ReferenceEngine } from "../src/api/client";
import { CANARY_MAX_TOKENS, CANARY_POOL } from "../src/canary/prompts";
import { checkReferenceSet, type ReferenceSet } from "../src/canary/stored";

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`);
  const v = i > 0 ? process.argv[i + 1] : d;
  if (v === undefined) throw new Error(`--${k} is required`);
  return v;
};

const engine = new ReferenceEngine(arg("engine"), "reference");
const n = Math.min(CANARY_POOL.length, Number(arg("prompts", "48")));
// Evenly spread over the pool, so every kind of prompt is in.
const prompts = Array.from({ length: n }, (_, i) => CANARY_POOL[Math.floor((i * CANARY_POOL.length) / n)]!);
const maxTokens = Math.max(...CANARY_MAX_TOKENS);
const set: ReferenceSet = { v: 1, model: arg("model"), manifestRoot: arg("manifest"), engine: arg("name"), generatedAt: new Date().toISOString(), maxTokens, modes: {} };

const jobs: (() => Promise<void>)[] = [];
for (const [mode, enable_thinking] of [["thinking", true], ["plain", false]] as const) {
  const m: ReferenceSet["modes"][string] = { outputs: {}, tools: [] };
  set.modes[mode] = m;
  const ask = async (body: Record<string, unknown>) => {
    const r = await engine.chat({ temperature: 0, stream: true, chat_template_kwargs: { enable_thinking }, ...body });
    if (!r.ok) throw new Error(`${mode}: ${r.error?.message}`);
    return r;
  };
  for (const p of prompts)
    jobs.push(async () => {
      const { content, reasoning, finish_reason } = (await ask({ messages: p.messages, max_tokens: maxTokens })).assembled;
      m.outputs[p.id] = { content, reasoning, finish_reason };
    });
  TOOL_CASES.forEach((c, i) => jobs.push(async () => void (m.tools[i] = judgeCase(c, await ask({ messages: c.messages, tools: TOOLS, tool_choice: "auto", max_tokens: TOOL_MAX_TOKENS })))));
}
let next = 0;
let done = 0;
await Promise.all(
  Array.from({ length: Number(arg("parallel", "4")) }, async () => {
    for (let j = jobs[next++]; j; j = jobs[next++]) {
      await j();
      if (++done % 20 === 0) console.log(`${done}/${jobs.length}`);
    }
  }),
);
writeFileSync(arg("out"), JSON.stringify(checkReferenceSet(set)));
console.log(`${jobs.length} answers -> ${arg("out")}`);
