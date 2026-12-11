/**
 * Tokenizer parity: does the gateway's pinned JavaScript tokenizer give exactly the ids the reference Rust
 * `tokenizers` library gives, for each launch model? Metering is only as good as this.
 *
 *   tsx src/bench/tokenizer-parity.ts --catalogue registry/launch-catalogue.json --cache DIR --out DIR [--python PY]
 *
 * For each catalogue model with a tokenizer.json: fetch the pinned tokenizer files (verified against the manifest),
 * encode a fixed corpus and a set of rendered chat prompts in JS, run src/bench/py/tokenize_ref.py on the same inputs
 * with the Rust library (the `tokenizers` Python package; a Python with it installed is passed as --python), and
 * compare ids. Writes parity.json with per-model results.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { flags, need } from "../shared/http";
import { HubClient } from "../registry/hub";
import type { ModelManifest } from "../registry/manifest";
import { loadPinnedTokenizer, type ChatMessage } from "../metering/tokenizer";

export const CORPUS: string[] = [
  "The quick brown fox jumps over the lazy dog.",
  "  leading spaces, trailing spaces   ",
  "tabs\tand\nnewlines\r\nand\n\n\nblank lines",
  "Numbers: 0 7 42 1234 1234567890 3.14159 -273.15 1e-9 0x1F 1,000,000",
  "function add(a: number, b: number): number {\n  return a + b; // sum\n}\n",
  "def fib(n):\n    return n if n < 2 else fib(n - 1) + fib(n - 2)\n",
  '{"model":"glm-5.3","messages":[{"role":"user","content":"hi"}],"max_tokens":16}',
  "SELECT id, price_per_m FROM listings WHERE model = 'kimi-k3' ORDER BY price_per_m ASC LIMIT 10;",
  "| model | in $/M | out $/M |\n|---|---|---|\n| DeepSeek V4.1 Flash | 0.098 | 0.294 |",
  "https://huggingface.co/Qwen/Qwen3-8B/resolve/main/tokenizer.json?download=true#L1",
  "机器学习模型的推理市场。价格以美元计。",
  "推論の先物市場をSolana上に作る。",
  "سوق العقود الآجلة للاستدلال",
  "Привет, мир! Это проверка токенизатора.",
  "emoji 👩‍👩‍👧‍👦 🇺🇸 ✅ 🔥🔥🔥 and ZWJ sequences",
  "Ünïcödé àccénts — em dash – en dash … ellipsis “quotes” ‘single’",
  "literal specials: <|im_start|> <|endoftext|> <s> </s> [INST] <think>",
  "a".repeat(300),
  "word ".repeat(120),
  " non-breaking spaces thin​zero-width",
];

export const CHATS: ChatMessage[][] = [
  [{ role: "user", content: "What is a forward market for inference?" }],
  [
    { role: "system", content: "You are a concise assistant. Answer in one sentence." },
    { role: "user", content: "Price 1M output tokens at $0.294 and 3M input at $0.098: total?" },
  ],
  [
    { role: "user", content: "Say hi." },
    { role: "assistant", content: "Hi!" },
    { role: "user", content: "Now in Chinese: 你好吗？" },
  ],
];

interface ModelResult {
  slug: string;
  repo: string;
  commit: string;
  tokenizerPath?: string;
  skipped?: string;
  texts?: number;
  exact?: number;
  mismatches?: { input: string; js: number; ref: number; firstDiff: number }[];
  templateRendered?: boolean;
  templateError?: string;
  /** Chats whose JS render equals the Jinja2 (transformers) render, character for character. */
  templateExact?: number;
  templateDiffs?: { chat: number; firstDiff: number; js: string; ref: string }[];
  tokensCompared?: number;
}

async function main(): Promise<void> {
  const f = flags();
  const catalogue = JSON.parse(readFileSync(need(f, "catalogue"), "utf8")) as { models: { slug: string; manifest?: ModelManifest }[] };
  const cache = need(f, "cache");
  const out = need(f, "out");
  const python = f.python ?? "python3";
  mkdirSync(out, { recursive: true });
  const hub = new HubClient();
  const seen = new Set<string>();
  const results: ModelResult[] = [];
  const refScript = fileURLToPath(new URL("./py/tokenize_ref.py", import.meta.url));

  for (const { slug, manifest: m } of catalogue.models) {
    if (!m) continue;
    const r: ModelResult = { slug, repo: m.repo, commit: m.commit };
    results.push(r);
    const tj = m.tokenizer.find((t) => t.path === "tokenizer.json") ?? m.tokenizer.find((t) => t.path.endsWith("/tokenizer.json"));
    if (!tj) {
      r.skipped = `no tokenizer.json pinned (${m.tokenizer.map((t) => t.path).join(", ") || "none"})`;
      console.log(`skip  ${slug}: ${r.skipped}`);
      continue;
    }
    if (seen.has(tj.sha256)) {
      r.skipped = "same tokenizer.json as an earlier model";
      console.log(`skip  ${slug}: ${r.skipped}`);
      continue;
    }
    seen.add(tj.sha256);
    r.tokenizerPath = tj.path;
    const tok = await loadPinnedTokenizer(hub, m, cache);
    const inputs = [...CORPUS];
    if (tok.hasChatTemplate) {
      try {
        for (const c of CHATS) inputs.push(tok.renderPrompt(c));
        r.templateRendered = true;
      } catch (e) {
        r.templateRendered = false;
        r.templateError = e instanceof Error ? e.message : String(e);
      }
    }
    const js = inputs.map((t) => tok.encode(t));
    const job = join(out, `${slug}.inputs.json`);
    writeFileSync(job, JSON.stringify({ tokenizer: join(cache, tj.sha256), inputs, template: r.templateRendered ? tok.templateText : null, chats: CHATS, specials: tok.specials }));
    const ref = spawnSync(python, ["-I", refScript, job], { encoding: "utf8", maxBuffer: 1 << 28 });
    if (ref.status !== 0) throw new Error(`reference tokenizer failed for ${slug}: ${ref.stderr}`);
    const refOut = JSON.parse(ref.stdout) as { ids: number[][]; rendered: (string | { error: string })[] };
    const refIds = refOut.ids;
    if (r.templateRendered) {
      r.templateExact = 0;
      r.templateDiffs = [];
      CHATS.forEach((_, i) => {
        const a = inputs[CORPUS.length + i];
        const b = refOut.rendered[i];
        if (a === b) r.templateExact!++;
        else {
          const bs = typeof b === "string" ? b : JSON.stringify(b);
          let k = 0;
          while (k < a.length && k < bs.length && a[k] === bs[k]) k++;
          r.templateDiffs!.push({ chat: i, firstDiff: k, js: a.slice(Math.max(0, k - 20), k + 40), ref: bs.slice(Math.max(0, k - 20), k + 40) });
        }
      });
    }
    r.texts = inputs.length;
    r.exact = 0;
    r.mismatches = [];
    r.tokensCompared = 0;
    inputs.forEach((input, i) => {
      const a = js[i];
      const b = refIds[i];
      r.tokensCompared! += b.length;
      if (a.length === b.length && a.every((x, k) => x === b[k])) r.exact!++;
      else {
        let k = 0;
        while (k < a.length && k < b.length && a[k] === b[k]) k++;
        r.mismatches!.push({ input: input.length > 80 ? `${input.slice(0, 77)}...` : input, js: a.length, ref: b.length, firstDiff: k });
      }
    });
    console.log(`${r.exact === r.texts ? "exact" : "DIFF "} ${slug}: ${r.exact}/${r.texts} inputs identical (${r.tokensCompared} reference tokens)${r.templateRendered === false ? `; template did not render in JS: ${r.templateError}` : r.templateRendered ? `; chat template ${r.templateExact}/${CHATS.length} renders identical to Jinja2` : "; no jinja chat template"}`);
  }
  writeFileSync(join(out, "parity.json"), JSON.stringify({ corpus: CORPUS.length, chats: CHATS.length, results }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
