/**
 * Every build the installer offers (node/install/src/models.ts) is matched by the node's own matcher (src/catalog.ts)
 * to the gateway manifest it pins, the way each engine reports it: llama.cpp by the weights file it loaded, vLLM,
 * SGLang and mlx_lm by the Hub repo they serve. The installer and the node therefore agree on every catalogue entry.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { CATALOG as GATEWAY } from "../../api/src/catalog/models";
import { autoMatch } from "../src/catalog";
import { CATALOG } from "../install/src/models";

test("every pinned build is found by the node's own matcher, the way each engine reports it", async () => {
  // What `GET /v1/models` hands the node, built from the gateway catalogue.
  const cat = GATEWAY.map((g) => ({ id: g.id, contextLength: g.contextLength, supports: g.supports, manifests: g.manifests.map((x) => ({ root: x.root, repo: x.repo, commit: x.commit, file: x.file ?? null, quantization: x.quantization, base: x.base ?? null })) }));
  const engine = (o: Partial<{ name: string; path: string | null; repo: string | null; quantization: string | null }>) => ({ name: "m", path: null, repo: null, contextLength: null, quantization: null, supportsTools: null, ...o });
  for (const m of CATALOG) {
    const g = GATEWAY.find((x) => x.id === m.id)!;
    if (m.ollama) {
      const file = g.manifests.find((x) => x.root === m.ollama!.manifestRoot)!.file!;
      // llama.cpp reports the weights file it loaded.
      const hit = autoMatch(cat, engine({ name: file, path: `/models/${file}` }));
      assert.equal(hit?.model.id, m.id, `${m.id}: llama.cpp with ${file}`);
      assert.equal(hit?.manifest.root, m.ollama.manifestRoot, `${m.id}: the GGUF build, not another`);
    }
    for (const b of [m.vllm, m.mlx]) {
      if (!b) continue;
      // vLLM, SGLang and mlx_lm report the Hub repo they serve.
      const hit = autoMatch(cat, engine({ name: b.repo, repo: b.repo }));
      assert.equal(hit?.model.id, m.id, `${m.id}: ${b.repo}`);
      assert.equal(hit?.manifest.root, b.manifestRoot, `${m.id}: the ${b.repo} build`);
    }
  }
});
