/**
 * Offline test doubles: a tiny but real pinned tokenizer (WordLevel over whitespace words, a chat template in
 * tokenizer_config.json), and a deterministic stub "model" with variants, so the verifier's logic runs with no
 * network and no model weights. Usage follows what E3 measured on a real engine: the engine's completion count is
 * the visible tokens plus one end token when generation stops on its own.
 */
import { createHash } from "node:crypto";

import { PinnedTokenizer, type ChatMessage } from "@cusp/gateway/src/metering/tokenizer";

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const enc = (o: unknown) => Buffer.from(JSON.stringify(o));

export const STUB_WORDS =
  "the a of to and in is it that for on with as was at by an be this from or are which you not but have one all were they there we can more about when your would their what so out up if will into some time only these two may then do first any my now over such like our also even most made after did many before must through back years where much way well down should because each just those people how too little state good very make world still own see men work long here get both between life being under never day same another know while last might us great old year off come since against go came right used take three".split(
    " ",
  );

/** A model reached by tests through the pinned tokenizer below. */
export const STUB_MANIFEST = "aa".repeat(32);
export const STUB_MANIFEST_Q3 = "bb".repeat(32);
export const STUB_MODEL = "stub/stub-8b";

export function stubTokenizer(): PinnedTokenizer {
  const vocab: Record<string, number> = { "[UNK]": 0, "<s>": 1, "</s>": 2, "<think>": 3, "</think>": 4 };
  for (const w of [...STUB_WORDS, "user", "assistant", "system", ":"]) vocab[w] ??= Object.keys(vocab).length;
  const tokenizerJson = enc({
    version: "1.0",
    added_tokens: [1, 2, 3, 4].map((id) => ({ id, content: Object.keys(vocab)[id], single_word: false, lstrip: false, rstrip: false, normalized: false, special: true })),
    normalizer: null,
    pre_tokenizer: { type: "WhitespaceSplit" },
    post_processor: null,
    decoder: null,
    model: { type: "WordLevel", vocab, unk_token: "[UNK]" },
  });
  const tokenizerConfig = enc({
    bos_token: "<s>",
    eos_token: "</s>",
    chat_template: "{{ bos_token }}{% for m in messages %}{{ m.role }} : {{ m.content }} {{ eos_token }} {% endfor %}{% if add_generation_prompt %}assistant :{% endif %}",
  });
  const manifest = {
    manifestRoot: STUB_MANIFEST,
    tokenizer: [
      { path: "tokenizer.json", sha256: sha256(tokenizerJson), size: tokenizerJson.length },
      { path: "tokenizer_config.json", sha256: sha256(tokenizerConfig), size: tokenizerConfig.length },
    ],
    chatTemplate: { path: "tokenizer_config.json", sha256: sha256(tokenizerConfig), size: tokenizerConfig.length, source: "tokenizer_config.json" as const },
  };
  return new PinnedTokenizer(manifest, { tokenizerJsonPath: "tokenizer.json", tokenizerJson, tokenizerConfigPath: "tokenizer_config.json", tokenizerConfig });
}

export type Variant = "honest" | "substitute" | "drifty" | "quantized";

/**
 * Deterministic greedy output for a prompt. `substitute` is another model: its words come from another stream.
 * `drifty` is the honest model on other hardware: it diverges from the reference late in 1 of 6 prompts, like the
 * CPU-vs-Metal run in E2. `quantized` is low-bit weights: close enough to keep the first 60% of every answer (so it
 * passes canaries) but a token in four differs after that.
 */
export function stubGenerate(variant: Variant, messages: unknown, maxTokens: number): { words: string[]; finish: "stop" | "length" } {
  const key = JSON.stringify(messages);
  const h = sha256(key);
  const natural = 20 + (parseInt(h.slice(0, 4), 16) % 40);
  const n = Math.min(natural, maxTokens);
  const stream = variant === "substitute" ? sha256(`substitute:${key}`) : h;
  const words: string[] = [];
  let state = stream;
  for (let i = 0; i < n; i++) {
    state = sha256(state);
    words.push(STUB_WORDS[parseInt(state.slice(0, 6), 16) % STUB_WORDS.length]!);
  }
  if (variant === "drifty" && parseInt(h.slice(4, 6), 16) % 6 === 0) {
    for (let i = Math.floor(n * 0.7); i < n; i++) words[i] = driftWord(i);
  }
  if (variant === "quantized") {
    for (let i = Math.ceil(n * 0.6); i < n; i += 4) words[i] = STUB_WORDS[(i * 13 + 5) % STUB_WORDS.length]!;
  }
  return { words, finish: n < maxTokens ? "stop" : "length" };
}

/** The word drifty hardware flips to at position i (a near tie for the reference). */
export const driftWord = (i: number) => STUB_WORDS[(i * 7) % STUB_WORDS.length]!;

/** Engine usage for a stub answer: prompt tokens from the template, completion = words + 1 end token on stop. */
export function stubUsage(tok: PinnedTokenizer, messages: unknown, out: { words: string[]; finish: string }) {
  return { prompt: tok.promptIds(messages as ChatMessage[]).length, completion: out.words.length + (out.finish === "stop" ? 1 : 0) };
}
