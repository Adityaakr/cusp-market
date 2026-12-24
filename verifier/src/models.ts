/**
 * Which pinned files the verifier uses for a model manifest. The launch catalogue (gateway/registry/
 * launch-catalogue.json, built by gateway/src/registry/cli.ts from the Hub API) holds each manifest; a quantized
 * build that ships no tokenizer.json (a GGUF repo) is counted with its base model's pinned tokenizer and template,
 * which the quantization does not change.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { HubClient } from "@cusp/gateway/src/registry/hub";
import type { ModelManifest } from "@cusp/gateway/src/registry/manifest";
import { loadPinnedTokenizer, type FileCache, type PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";

export interface CatalogueEntry {
  slug: string;
  manifest: ModelManifest;
}

export function readCatalogue(path?: string): CatalogueEntry[] {
  const file = path ?? createRequire(import.meta.url).resolve("@cusp/gateway/registry/launch-catalogue.json");
  return (JSON.parse(readFileSync(file, "utf8")) as { models: CatalogueEntry[] }).models;
}

const hasTokenizerJson = (m: ModelManifest) => m.tokenizer.some((t) => t.path === "tokenizer.json" || t.path.endsWith("/tokenizer.json"));

export class ModelRegistry {
  private readonly byRoot = new Map<string, ModelManifest>();
  private readonly tokenizers = new Map<string, Promise<PinnedTokenizer>>();

  constructor(
    entries: CatalogueEntry[],
    private readonly cache: string | FileCache,
    private readonly hub: HubClient = new HubClient(),
    /** Keep every tokenizer loaded; off where memory is short and the caller keeps the one it uses. */
    private readonly keep = true,
  ) {
    for (const e of entries) this.byRoot.set(e.manifest.manifestRoot, e.manifest);
  }

  manifest(root: string): ModelManifest | undefined {
    return this.byRoot.get(root);
  }

  /** The manifest whose tokenizer and chat template count tokens for `root`, or undefined when none is pinned. */
  tokenizerManifest(root: string): ModelManifest | undefined {
    const m = this.byRoot.get(root);
    if (!m) return undefined;
    if (hasTokenizerJson(m)) return m;
    for (const repo of m.baseModel?.repos ?? []) {
      const base = [...this.byRoot.values()].find((x) => x.repo === repo && hasTokenizerJson(x));
      if (base) return base;
    }
    return undefined;
  }

  tokenizer(root: string): Promise<PinnedTokenizer> | undefined {
    const tm = this.tokenizerManifest(root);
    if (!tm) return undefined;
    let t = this.tokenizers.get(tm.manifestRoot);
    if (!t) {
      t = loadPinnedTokenizer(this.hub, tm, this.cache);
      if (!this.keep) return t;
      this.tokenizers.set(tm.manifestRoot, t);
      t.catch(() => this.tokenizers.delete(tm.manifestRoot));
    }
    return t;
  }
}
