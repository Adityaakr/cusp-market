/**
 * The agent-facing files stay in step: the skill served at /skills/cusp/SKILL.md is the one in distribution/, and the
 * /agents hub, agents.md, the skill and llms.txt name the same MCP endpoint and the same tools as the MCP core
 * (sdk/src/mcp.ts). Agent files carry no network-stage or "test USDC" wording and no OpenAI in prose.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const read = (p: string) => readFileSync(`${ROOT}/${p}`, "utf8");

const hub = read("components/agents-hub/hub.ts");
const agentsMd = read("public/agents.md");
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
  for (const [name, text] of [["hub", hub], ["agents.md", agentsMd], ["SKILL.md", skill], ["llms.txt", llms]] as const) {
    const named = toolsIn(text);
    for (const t of coreTools) assert.ok(named.has(t), `${name} does not name ${t}`);
    for (const t of named) assert.ok(coreTools.has(t), `${name} names ${t}, which the MCP core does not offer`);
  }
});

test("every agent file points at the same MCP endpoint", () => {
  for (const text of [agentsMd, skill, llms]) assert.match(text, /https:\/\/api\.cusp\.fi\/mcp\b/);
  assert.match(hub, /`\$\{apiBase\}\/mcp`/);
});

test("agent files carry no network-stage wording, no test USDC and no OpenAI in prose", () => {
  for (const [name, text] of [["agents.md", agentsMd], ["SKILL.md", skill]] as const) {
    assert.doesNotMatch(text, /devnet|testnet|test (?:tokens?|usdc|credits?)/i, name);
    assert.doesNotMatch(text, /\bOpenAI\b/, name);
    assert.doesNotMatch(text, /open[- ]source/i, name);
  }
});
