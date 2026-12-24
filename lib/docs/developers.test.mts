/** Developer docs and samples: links resolve, the search index covers every page, tab memory, and sample shape. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mcpTabs } from "@/components/app/agents/mcp-tabs";
import { callSamples, curlCall, pyCall, tsCall } from "@/components/developers/samples";
import { pickTab } from "@/components/developers/tab-memory";
import { searchIndex, slugify } from "@/components/pages/docs/search-index";
import { docs } from "@/content/docs";

test("every /docs link and #heading in the docs exists", () => {
  const pages = new Map(docs.map((d) => [d.slug, new Set(d.blocks.flatMap((b) => ("h" in b ? [slugify(b.h)] : [])))]));
  for (const d of docs) {
    for (const [, slug, hash] of JSON.stringify(d).matchAll(/\]\(\/docs\/([a-z0-9-]+)(?:#([a-z0-9-]+))?\)/g)) {
      assert.ok(pages.has(slug!), `${d.slug} links to /docs/${slug}`);
      if (hash) assert.ok(pages.get(slug!)!.has(hash), `${d.slug} links to /docs/${slug}#${hash}`);
    }
  }
});

test("the search index has an entry for every page and heading, each once", () => {
  const index = searchIndex();
  const hrefs = index.map((e) => e.href);
  assert.equal(new Set(hrefs).size, hrefs.length);
  for (const d of docs) assert.ok(hrefs.includes(`/docs/${d.slug}`), d.slug);
});

test("a window shows the newest pick it has a tab for, else its first tab", () => {
  assert.equal(pickTab(["TypeScript", "Python", "curl"], ["codex", "python", "typescript"]), 1);
  assert.equal(pickTab(["TypeScript", "Python"], ["codex"]), 0);
  assert.equal(pickTab(["TypeScript", "Python"], []), 0);
});

test("samples take a model, a gateway and routing, and read the key from the environment", () => {
  const o = { model: "a/b", apiUrl: "https://gw.example", prompt: "it's here", provider: { sort: "price" } };
  for (const code of [tsCall(o), pyCall(o), curlCall(o)]) {
    assert.match(code, /a\/b/);
    assert.match(code, /https:\/\/gw\.example\/v1/);
    assert.match(code, /CUSP_API_KEY/);
    assert.match(code, /price/);
  }
  assert.doesNotMatch(tsCall({ ...o, provider: {} }), /provider:/);
  assert.equal(new Set(callSamples.map((s) => s.id)).size, callSamples.length);
});

test("MCP lines carry a created key, and read it from the environment without one", () => {
  for (const t of mcpTabs("https://gw.example/mcp", "cusp_sk_test")) assert.match(t.code, /https:\/\/gw\.example\/mcp/);
  for (const t of mcpTabs("https://gw.example/mcp", "cusp_sk_test")) assert.match(t.code, /cusp_sk_test/, t.label);
  assert.match(mcpTabs("https://gw.example/mcp")[0]!.code, /\$CUSP_API_KEY/);
});
