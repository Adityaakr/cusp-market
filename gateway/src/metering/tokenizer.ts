/**
 * A pinned tokenizer: the gateway's own token counter for a model, loaded only from files whose SHA-256 matches the
 * registry manifest. Same bytes, same counts: if a model's tokenizer or chat template changes upstream, the manifest
 * changes, and metering with the old pins refuses to load the new files instead of silently counting differently.
 *
 * Prompt tokens are counted by rendering the model's chat template and tokenizing the result; completion tokens by
 * tokenizing the returned text. E3 (SUP appendix E) measured that on a real llama.cpp server the provider's count
 * equals this independent count, or is one higher when generation ends on the end-of-turn token.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Template } from "@huggingface/jinja";
import { Tokenizer } from "@huggingface/tokenizers";

import type { HubClient } from "../registry/hub";
import type { ModelManifest, PinnedFile } from "../registry/manifest";

export interface ChatMessage {
  role: string;
  content: string | null | { type: string; text?: string }[];
  name?: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
}

export class PinMismatchError extends Error {}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Throws unless `bytes` hash to the manifest's pin for `path`. */
export function checkPin(pins: PinnedFile[], path: string, bytes: Uint8Array): void {
  const pin = pins.find((p) => p.path === path);
  if (!pin) throw new PinMismatchError(`${path} is not pinned in the manifest`);
  const got = sha256(bytes);
  if (got !== pin.sha256) throw new PinMismatchError(`${path}: sha256 ${got} does not match the pinned ${pin.sha256}`);
}

export interface PinnedFiles {
  /** Path of tokenizer.json inside the repo (top level, or a tokenizer folder). */
  tokenizerJsonPath: string;
  tokenizerJson: Uint8Array;
  tokenizerConfigPath: string;
  tokenizerConfig: Uint8Array;
  /** A separate chat template file, when the repo has one. */
  chatTemplatePath?: string;
  chatTemplate?: Uint8Array;
}

export class PinnedTokenizer {
  private readonly tok: Tokenizer;
  private readonly template: Template | null;
  /** The pinned chat template's source, if any. */
  readonly templateText: string | null;
  /** bos/eos/pad/unk token strings from tokenizer_config.json, passed to the template as transformers does. */
  readonly specials: Record<string, string | null>;
  readonly manifestRoot: string;

  constructor(manifest: Pick<ModelManifest, "tokenizer" | "chatTemplate" | "manifestRoot">, files: PinnedFiles) {
    checkPin(manifest.tokenizer, files.tokenizerJsonPath, files.tokenizerJson);
    checkPin(manifest.tokenizer, files.tokenizerConfigPath, files.tokenizerConfig);
    const config = JSON.parse(Buffer.from(files.tokenizerConfig).toString("utf8")) as Record<string, unknown>;
    this.tok = new Tokenizer(JSON.parse(Buffer.from(files.tokenizerJson).toString("utf8")), config);

    let templateText: string | null = null;
    if (files.chatTemplate && files.chatTemplatePath) {
      if (!manifest.chatTemplate || manifest.chatTemplate.path !== files.chatTemplatePath) throw new PinMismatchError(`${files.chatTemplatePath} is not the manifest's chat template`);
      const got = sha256(files.chatTemplate);
      if (got !== manifest.chatTemplate.sha256) throw new PinMismatchError(`${files.chatTemplatePath}: sha256 ${got} does not match the pinned ${manifest.chatTemplate.sha256}`);
      const text = Buffer.from(files.chatTemplate).toString("utf8");
      templateText = files.chatTemplatePath.endsWith(".json") ? (JSON.parse(text) as { chat_template: string }).chat_template : text;
    } else if (typeof config.chat_template === "string") {
      templateText = config.chat_template;
    } else if (Array.isArray(config.chat_template)) {
      templateText = (config.chat_template as { name: string; template: string }[]).find((t) => t.name === "default")?.template ?? null;
    }
    this.template = templateText ? new Template(templateText) : null;
    this.templateText = templateText;
    const tokenText = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" && "content" in v ? String((v as { content: unknown }).content) : null);
    this.specials = { bos_token: tokenText(config.bos_token), eos_token: tokenText(config.eos_token), pad_token: tokenText(config.pad_token), unk_token: tokenText(config.unk_token) };
    this.manifestRoot = manifest.manifestRoot;
  }

  /** Token ids of raw text, without special tokens added. */
  encode(text: string): number[] {
    return this.tok.encode(text, { add_special_tokens: false }).ids;
  }

  count(text: string): number {
    return this.encode(text).length;
  }

  /** Text of token ids (special tokens kept). */
  decode(ids: number[]): string {
    // tokenizers.js rejects an empty list; the text of no tokens is "".
    if (ids.length === 0) return "";
    return this.tok.decode(ids, { skip_special_tokens: false });
  }

  get hasChatTemplate(): boolean {
    return this.template !== null;
  }

  /** The exact prompt string the model sees, from its own chat template. */
  renderPrompt(messages: ChatMessage[], extra: Record<string, unknown> = {}): string {
    if (!this.template) throw new Error("this model's manifest pins no chat template");
    return this.template.render({ messages, add_generation_prompt: true, dict: jinjaDict, ...this.specials, ...extra });
  }

  /** Prompt token ids: the rendered template, tokenized; special tokens in it are already literal text. */
  promptIds(messages: ChatMessage[], extra: Record<string, unknown> = {}): number[] {
    return this.encode(this.renderPrompt(messages, extra));
  }
}

/** Where downloaded tokenizer files are kept, by SHA-256. What it returns is verified again. */
export interface FileCache {
  get(sha256: string): Uint8Array | null;
  put(sha256: string, bytes: Uint8Array): void;
}

function dirCache(dir: string): FileCache {
  mkdirSync(dir, { recursive: true });
  return { get: (h) => (existsSync(join(dir, h)) ? new Uint8Array(readFileSync(join(dir, h))) : null), put: (h, b) => writeFileSync(join(dir, h), b) };
}

/**
 * Fetch a model's tokenizer files at its pinned commit through the Hub client, verify every byte against the
 * manifest, cache them (a directory, or any FileCache) by SHA-256, and build the tokenizer. A cache hit is re-verified.
 */
export async function loadPinnedTokenizer(hub: HubClient, manifest: ModelManifest, cacheAt: string | FileCache): Promise<PinnedTokenizer> {
  const pick = (name: string) => {
    const all = manifest.tokenizer.filter((t) => t.path === name || t.path.endsWith(`/${name}`));
    // Prefer the top-level file; fall back to a tokenizer folder (Qwen4's tokenizer-compat/).
    return all.find((t) => t.path === name) ?? all[0];
  };
  const tj = pick("tokenizer.json");
  if (!tj) throw new Error(`${manifest.repo} pins no tokenizer.json (it has ${manifest.tokenizer.map((t) => t.path).join(", ") || "nothing"}); this loader reads tokenizer.json only`);
  const dir = tj.path.includes("/") ? tj.path.slice(0, tj.path.lastIndexOf("/") + 1) : "";
  const tc = manifest.tokenizer.find((t) => t.path === `${dir}tokenizer_config.json`) ?? pick("tokenizer_config.json");
  if (!tc) throw new Error(`${manifest.repo} pins no tokenizer_config.json`);
  const cache = typeof cacheAt === "string" ? dirCache(cacheAt) : cacheAt;
  const get = async (f: PinnedFile) => {
    const kept = cache.get(f.sha256);
    if (kept && sha256(kept) === f.sha256) return kept;
    const b = await hub.file(manifest.repo, manifest.commit, f.path);
    if (sha256(b) !== f.sha256) throw new PinMismatchError(`${manifest.repo}@${manifest.commit} ${f.path}: downloaded bytes do not match the pin`);
    cache.put(f.sha256, b);
    return b;
  };
  const files: PinnedFiles = { tokenizerJsonPath: tj.path, tokenizerJson: await get(tj), tokenizerConfigPath: tc.path, tokenizerConfig: await get(tc) };
  if (manifest.chatTemplate?.source === "file") {
    files.chatTemplatePath = manifest.chatTemplate.path;
    files.chatTemplate = await get(manifest.chatTemplate);
  }
  return new PinnedTokenizer(manifest, files);
}

/** Turn the template engine's runtime values (objects with `type` and `value`, Maps for mappings) into plain JS. */
function plain(x: unknown): unknown {
  if (x && typeof x === "object" && "type" in x && "value" in x) x = (x as { value: unknown }).value;
  if (x instanceof Map) return Object.fromEntries([...x].map(([k, v]) => [k, plain(v)]));
  if (Array.isArray(x)) return x.map(plain);
  return x;
}

/**
 * Python's `dict(mapping, **kwargs)`, which Jinja2 provides to chat templates (DeepSeek V4.1 builds messages with it)
 * and @huggingface/jinja does not. Positional mappings and the trailing keyword-argument mapping merge left to right.
 */
function jinjaDict(...args: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const a of args) {
    const p = plain(a);
    if (p && typeof p === "object" && !Array.isArray(p)) Object.assign(out, p);
  }
  return out;
}
