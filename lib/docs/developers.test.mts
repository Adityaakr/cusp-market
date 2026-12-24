/** Developer docs and samples: links resolve, the search index covers every page, tab memory, and sample shape. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mcpTabs } from "@/components/app/agents/mcp-tabs";
import { callSamples, curlCall, pyCall, tsCall } from "@/components/developers/samples";
import { chooseModel } from "@/components/developers/model-choice";
import { forModel, markFor, mcpWith, takesModel, thinkingIn } from "@/components/developers/model-samples";
import { claudeMcp, exampleModel, pyStream, tsStream } from "@/components/developers/samples";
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

test("the model picker rewrites every sample that names the example model, and nothing else", () => {
  const blocks = docs.flatMap((d) => d.blocks.flatMap((b) => ("code" in b ? [{ slug: d.slug, ...b }] : [])));
  const mine = blocks.filter(takesModel);
  assert.ok(mine.length >= 10, `${mine.length} samples`);
  for (const b of mine) {
    assert.equal(forModel(b.code, exampleModel, "never"), b.code);
    const off = forModel(b.code, "qwen/qwen3-8b", "switch");
    assert.ok(off.includes("qwen/qwen3-8b") && !off.includes(exampleModel), b.slug);
    // The Agent Kit action has no field for it, and the picker's note says so.
    if (/cuspChat/.test(b.code)) {
      assert.equal(thinkingIn(off), "unhandled");
      continue;
    }
    // A chat request turns Qwen3's thinking off; a price check or a catalogue read has nothing to turn off.
    if (/messages/.test(b.code) && !/^curl -s /.test(b.code)) assert.match(off, /reasoning"?: ?\{ ?"?effort"?: ?"none" ?\}/, `${b.slug}: ${off}`);
    assert.equal(thinkingIn(off), /messages/.test(b.code) && !/^curl -s /.test(b.code) ? "handled" : "none", b.slug);
    const always = forModel(b.code, "openai/gpt-oss-20b", "always");
    assert.ok(!always.includes(exampleModel), b.slug);
    if (/messages/.test(b.code) && !/^curl -s /.test(b.code)) assert.ok(/stream"?[:=] ?[tT]rue/.test(always) || /max_tokens"?: 1024/.test(always) || !/max_tokens/.test(always), `${b.slug}: ${always}`);
  }
  assert.equal(takesModel({ lang: "json", code: `{"model":"${exampleModel}"}` }), false, "an example answer stays as it was");
  assert.equal(forModel(tsCall(), "openai/gpt-oss-20b", "always"), tsStream({ model: "openai/gpt-oss-20b" }));
  // Auto may pick a model with a switch or one that always thinks: the code turns thinking off where it can, and streams.
  const auto = forModel(tsCall(), "cusp/auto", "auto");
  assert.match(auto, /model: "cusp\/auto"[\s\S]*reasoning: \{"effort":"none"\}[\s\S]*stream: true/);
  assert.match(mcpWith(claudeMcp(), "openai/gpt-oss-20b"), /^claude mcp add[\s\S]*\nclaude ".*openai\/gpt-oss-20b/);
  for (const c of [tsCall(), tsStream(), pyCall(), pyStream(), curlCall()]) assert.match(c.split("\n")[markFor(c)[0]! - 1]!, /\/v1/);
});

test("the remembered model is used while it is live, else the fastest that answers at once", () => {
  const m = (id: string, endpoints: number, reasoning: boolean) => ({ id, cusp: { endpoints, supports: { tools: true, json: true, reasoning } } }) as never;
  const models = [m("qwen/qwen3-8b", 1, true), m("qwen/qwen3-4b", 0, true), m("openai/gpt-oss-20b", 1, true), m("google/gemma-4-26b-a4b-it", 1, false)];
  assert.deepEqual([chooseModel(models, null).id, chooseModel(models, null).thinking], ["google/gemma-4-26b-a4b-it", "never"]);
  assert.deepEqual([chooseModel(models, "qwen/qwen3-8b").id, chooseModel(models, "qwen/qwen3-8b").thinking], ["qwen/qwen3-8b", "switch"]);
  assert.equal(chooseModel(models, "openai/gpt-oss-20b").thinking, "always");
  assert.equal(chooseModel(models, "qwen/qwen3-4b").id, "google/gemma-4-26b-a4b-it", "a pick that went offline waits");
  const withAuto = [...models, { id: "cusp/auto", cusp: { auto: true, endpoints: 3, supports: { tools: true, json: true, reasoning: true } } } as never];
  assert.equal(chooseModel(withAuto, null).id, "google/gemma-4-26b-a4b-it", "Auto is offered, not the default");
  assert.equal(chooseModel(withAuto, null).options[0]!.id, "cusp/auto");
  assert.deepEqual([chooseModel(withAuto, "cusp/auto").id, chooseModel(withAuto, "cusp/auto").thinking], ["cusp/auto", "auto"]);
  assert.equal(chooseModel(null, "qwen/qwen3-8b").id, exampleModel, "before the catalogue is read");
});
