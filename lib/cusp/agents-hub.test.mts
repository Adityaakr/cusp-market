/**
 * The agent-facing files stay in step: the skill served at /skills/cusp/SKILL.md is the one in distribution/; the
 * /agents hub, the entry /agents.md, developers.md, the skill and llms.txt name the same MCP endpoint and
 * the same tools as the MCP core (sdk/src/mcp.ts); the entry links both guides and llms.txt links the entry; every
 * docs page has a markdown twin. Agent files carry no network-stage or "test USDC" wording and no OpenAI in prose.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { developerErrors, tools } from "@/components/agents-hub/hub";
import { docs } from "@/content/docs";
import { docMarkdown, docsIndexMarkdown } from "@/lib/cusp/doc-markdown";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const read = (p: string) => readFileSync(`${ROOT}/${p}`, "utf8");

const hub = read("components/agents-hub/hub.ts");
const entry = read("public/agents.md");
const agentsMd = read("public/agents/developers.md");
const quickstart = read("public/agents/quickstart.md");
const skill = read("public/skills/cusp/SKILL.md");
const llms = read("public/llms.txt");
const core = read("sdk/src/mcp.ts");

const toolsIn = (s: string) => new Set([...s.matchAll(/\bcusp_[a-z0-9_]+\b/g)].map((m) => m[0]).filter((t) => t !== "cusp_sk_"));
const coreTools = new Set([...core.matchAll(/name: "(cusp_[a-z0-9_]+)"/g)].map((m) => m[1]!));

test("the served skill is the distributed skill", () => {
  assert.equal(skill, read("distribution/skills/cusp/SKILL.md"));
  assert.match(skill, /^---\nname: cusp\ndescription: \|/);
});

test("the MCP core offers the tools the hub, agents.md, the skill and llms.txt name", () => {
  assert.ok(coreTools.size >= 9, `core tools: ${[...coreTools]}`);
  for (const [name, text] of [["hub", hub], ["agents.md", entry], ["developers.md", agentsMd], ["SKILL.md", skill], ["llms.txt", llms]] as const) {
    const named = toolsIn(text);
    for (const t of coreTools) assert.ok(named.has(t), `${name} does not name ${t}`);
    for (const t of named) assert.ok(coreTools.has(t), `${name} names ${t}, which the MCP core does not offer`);
  }
});

test("each tool's example on the buying guide is a call the tool accepts", () => {
  // The SDK's classes do not load under Node's type stripping, so the definitions are read as text.
  const shared = core.slice(0, core.indexOf("export const CUSP_TOOLS"));
  const blocks = new Map(core.split(/(?=\{\n\s+name: "cusp_)/).slice(1).map((b) => [/name: "(\w+)"/.exec(b)![1]!, b]));
  for (const t of tools) {
    const spec = blocks.get(t.name)!;
    assert.equal(/needs: "(\w+)"/.exec(spec)![1], t.needs, t.name);
    assert.ok(t.example.startsWith(`${t.name} {`), t.example);
    const schema = /inputSchema: (.*)/.exec(spec)![1]!;
    const known = /hatSchema/.test(schema) ? shared : schema;
    const args = [...t.example.matchAll(/(\w+): /g)].map((m) => m[1]!);
    for (const a of args) assert.match(known, new RegExp(`\\b${a}\\b`), `${t.name} takes no ${a}`);
    const required = /required: \[([^\]]*)\]/.exec(schema)?.[1] ?? (known === shared ? '"model", "messages"' : "");
    for (const [, r] of required.matchAll(/"(\w+)"/g)) assert.ok(args.includes(r!), `${t.name} needs ${r}`);
  }
});

test("the buying guide lists every refusal code in docs/agent-wallets.md, with its status", () => {
  const refusals = read("docs/agent-wallets.md").split("## Refusals")[1]!.split("\n## ")[0]!;
  const codes = [...refusals.matchAll(/^\| `(\w+)` \| (\d{3}) \|/gm)];
  assert.ok(codes.length >= 16);
  for (const [, code, status] of codes) assert.equal(developerErrors.find((e) => e.code === code)?.status, Number(status), code);
});

test("every agent file points at the same MCP endpoint", () => {
  for (const text of [entry, agentsMd, skill, llms]) assert.match(text, /https:\/\/api\.cusp\.fi\/mcp\b/);
  assert.match(hub, /`\$\{apiBase\}\/mcp`/);
});

test("agent files carry no network-stage wording, no test USDC and no OpenAI in prose", () => {
  for (const [name, text] of [["agents.md", entry], ["developers.md", agentsMd], ["SKILL.md", skill], ["quickstart.md", quickstart]] as const) {
    assert.doesNotMatch(text, /devnet|testnet|test (?:tokens?|usdc|credits?)/i, name);
    assert.doesNotMatch(text, /\bOpenAI\b/, name);
    assert.doesNotMatch(text, /open[- ]source/i, name);
  }
});

test("the entry links both guides, every file it lists exists, and llms.txt points at it", () => {
  for (const f of ["agents/developers.md", "agents/providers.md"]) {
    assert.match(entry, new RegExp(`https://cusp\\.fi/${f.replace(/[./]/g, "\\$&")}`), f);
    assert.ok(existsSync(`${ROOT}/public/${f}`), f);
  }
  for (const [, path] of entry.matchAll(/https:\/\/cusp\.fi(\/[\w./-]+\.(?:md|txt|json))/g)) {
    const served = path === "/docs.md" ? "app/docs-md/route.ts" : `public${path}`;
    assert.ok(existsSync(`${ROOT}/${served}`), `${path} is listed in agents.md but not served`);
  }
  assert.match(llms, /https:\/\/cusp\.fi\/agents\.md/);
  assert.match(hub, /\/agents\.md/);
  for (const text of [entry, agentsMd]) {
    assert.match(text, /safety contract/i);
    assert.match(text, /private key or seed phrase/);
  }
});

test("every docs page has a markdown twin with absolute links", () => {
  const index = docsIndexMarkdown();
  for (const d of docs) {
    assert.ok(index.includes(`https://cusp.fi/docs/${d.slug}.md`), d.slug);
    const md = docMarkdown(d);
    assert.match(md, new RegExp(`^# ${d.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\n`), d.slug);
    assert.doesNotMatch(md, /\]\(\//, `${d.slug} has a relative link`);
    const prose = md.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
    assert.doesNotMatch(prose, /<\/?(?:div|span|p|a|code|br|b|strong|em)\b/i, `${d.slug} has HTML`);
  }
});
