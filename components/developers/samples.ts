/**
 * The code samples a developer copies, in one place: the docs, the /agents hub, the home page and the app all read
 * these, so a sample is fixed once. Each one runs as written against the live API; scripts/test/samples-live.mts runs
 * them. Labels double as the remembered tab (tab-memory.ts), so keep them the same wherever a language appears.
 */
import { hasThinkingSwitch } from "@cusp/sdk/thinking";
import type { CodeSample } from "@/components/ui/code/CodeWindow";
import { apiBase, repoUrl } from "@/lib/site";

export const publicSite = "https://cusp.fi";
export const base = `${apiBase}/v1`;
export const mcpUrl = `${apiBase}/mcp`;
/** The model in static samples: a listed model with a live endpoint. The app fills in the live pick instead. */
export const exampleModel = "google/gemma-4-26b-a4b-it";
/** Asks the gateway to pick the best live model for each request. */
export const autoModel = "cusp/auto";
export const agentPrompt = `Read ${publicSite}/agents/developers.md and set up CUSP as my inference provider, with a spend cap of 1 USDC.`;

export type SampleOptions = {
  model?: string;
  prompt?: string;
  apiUrl?: string;
  provider?: Record<string, unknown> | null;
  /** Narrow and tall, for a panel that must not scroll sideways: the prompt sits in a variable and objects spread over lines. */
  tall?: boolean;
};

const HELLO = "Say hello in five words.";
/**
 * Fields past the OpenAI shape: routing preferences, and thinking off for a model that thinks first unless told not
 * to (Qwen3, or whichever model cusp/auto picks), so a copied example answers in seconds instead of thinking for a minute or two first.
 */
const extrasFor = (model: string, provider: Record<string, unknown> | null): Record<string, unknown> | null => {
  const x = { ...(provider ? { provider } : {}), ...(hasThinkingSwitch(model) || model === autoModel ? { reasoning: { effort: "none" } } : {}) };
  return Object.keys(x).length ? x : null;
};
const opts = (o: SampleOptions) => {
  const model = o.model ?? exampleModel;
  const provider = o.provider && Object.keys(o.provider).length ? o.provider : null;
  return { model, prompt: o.prompt ?? HELLO, v1: o.apiUrl ? `${o.apiUrl.replace(/\/+$/, "")}/v1` : base, provider, extras: extrasFor(model, provider) };
};
const tsExtras = (x: Record<string, unknown> | null, indent = "  ") => (x ? Object.entries(x).map(([k, v]) => `\n${indent}${k}: ${JSON.stringify(v)},`).join("") : "");
const pyLiterals = (s: string) => s.replace(/\btrue\b/g, "True").replace(/\bfalse\b/g, "False").replace(/\bnull\b/g, "None");
const pyJson = (v: unknown) => pyLiterals(JSON.stringify(v));
/** As Python prints it: a space after each colon and comma. */
const pyPretty = (v: unknown) =>
  pyLiterals(JSON.stringify(v, null, 1).replace(/\n\s*/g, " ").replace(/([{[]) /g, "$1").replace(/ ([}\]])/g, "$1"));

/** A JS object literal, one key per line when it would not fit on one. */
const tsObject = (v: Record<string, unknown>, indent: string) => {
  const one = `{ ${Object.entries(v).map(([k, x]) => `${k}: ${JSON.stringify(x)}`).join(", ")} }`;
  return one.length + indent.length <= 56 ? one : `{\n${Object.entries(v).map(([k, x]) => `${indent}  ${k}: ${JSON.stringify(x)},`).join("\n")}\n${indent}}`;
};

export function tsCall(o: SampleOptions = {}): string {
  const { model, prompt, v1, extras } = opts(o);
  if (o.tall) {
    const rows = extras ? Object.entries(extras).map(([k, v]) => `\n  ${k}: ${v && typeof v === "object" ? tsObject(v as Record<string, unknown>, "  ") : JSON.stringify(v)},`).join("") : "";
    return `import OpenAI from "openai";

const cusp = new OpenAI({
  baseURL: "${v1}",
  apiKey: process.env.CUSP_API_KEY,
});

const prompt = ${JSON.stringify(prompt)};

const res: any = await cusp.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: prompt }],${rows}
}${extras ? " as any" : ""});

const { provider, tier, costMicro } = res.cusp;
console.log(res.choices[0].message.content);
console.log(provider, tier, costMicro);`;
  }
  return `import OpenAI from "openai";

const cusp = new OpenAI({
  baseURL: "${v1}",
  apiKey: process.env.CUSP_API_KEY,
});

const res: any = await cusp.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: ${JSON.stringify(prompt)} }],${tsExtras(extras)}
}${extras ? " as any" : ""});

console.log(res.choices[0].message.content);
console.log(res.cusp.provider, res.cusp.tier, res.cusp.costMicro);`;
}

export function tsStream(o: SampleOptions = {}): string {
  const { model, prompt, v1, extras } = opts(o);
  return `import OpenAI from "openai";

const cusp = new OpenAI({ baseURL: "${v1}", apiKey: process.env.CUSP_API_KEY });

const stream = await cusp.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: ${JSON.stringify(prompt)} }],${tsExtras(extras)}
  stream: true,
  stream_options: { include_usage: true },
}${extras ? " as any" : ""});

for await (const chunk of stream as any) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
  if (chunk.cusp) console.log("\\n", chunk.cusp.tier, chunk.cusp.costMicro); // the last chunk
}`;
}

export function pyCall(o: SampleOptions = {}): string {
  const { model, prompt, v1, extras } = opts(o);
  if (o.tall) {
    const body = extras ? `\n    extra_body={\n${Object.entries(extras).map(([k, v]) => `        "${k}": ${pyPretty(v)},`).join("\n")}\n    },` : "";
    return `import os
from openai import OpenAI

cusp = OpenAI(
    base_url="${v1}",
    api_key=os.environ["CUSP_API_KEY"],
)
prompt = ${JSON.stringify(prompt)}

res = cusp.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": prompt}],${body}
)

print(res.choices[0].message.content)
print(res.model_extra["cusp"])  # provider, tier, cost, receipt`;
  }
  return `import os
from openai import OpenAI

cusp = OpenAI(
    base_url="${v1}",
    api_key=os.environ["CUSP_API_KEY"],
)

res = cusp.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": ${JSON.stringify(prompt)}}],${extras ? `\n    extra_body=${pyJson(extras)},` : ""}
)

meta = res.model_extra["cusp"]
print(res.choices[0].message.content)
print(meta["provider"], meta["tier"], meta["costMicro"])`;
}

export function pyStream(o: SampleOptions = {}): string {
  const { model, prompt, v1, extras } = opts(o);
  return `import os
from openai import OpenAI

cusp = OpenAI(base_url="${v1}", api_key=os.environ["CUSP_API_KEY"])

stream = cusp.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": ${JSON.stringify(prompt)}}],${extras ? `\n    extra_body=${pyJson(extras)},` : ""}
    stream=True,
    stream_options={"include_usage": True},
)

for chunk in stream:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="", flush=True)
    meta = (chunk.model_extra or {}).get("cusp")
    if meta:  # the last chunk
        print("\\n", meta["tier"], meta["costMicro"])`;
}

/** The body is single-quoted for the shell, so a quote in the prompt is escaped. */
const shellJson = (v: unknown, indent?: number) => JSON.stringify(v, null, indent).replace(/'/g, "'\\''");

export function curlCall(o: SampleOptions & { stream?: boolean } = {}): string {
  const { model, prompt, v1, extras } = opts(o);
  const body = { model, messages: [{ role: "user", content: prompt }], ...(extras ?? {}), ...(o.stream ? { stream: true, stream_options: { include_usage: true } } : {}) };
  const rows = Object.entries(body).map(([k, v]) => `    "${k}": ${o.tall ? shellJson(v, 2).replace(/\n/g, "\n    ") : shellJson(v)}`);
  return `curl ${o.stream ? "-N " : ""}${v1}/chat/completions \\
  -H "Authorization: Bearer $CUSP_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
${rows.join(",\n")}
  }'`;
}

/** No key: the answer is a 402 that names the price of this exact request. Nothing is paid. */
export function curlQuote(o: SampleOptions = {}): string {
  const { model, prompt, v1 } = opts(o);
  return `curl -s ${v1}/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}",
    "messages": ${shellJson([{ role: "user", content: prompt }])},
    "max_tokens": 64
  }'`;
}

export const claudeMcp = (url = mcpUrl) => `claude mcp add --transport http cusp ${url} \\
  --header "Authorization: Bearer $CUSP_API_KEY"`;
export const codexMcp = (url = mcpUrl) => `codex mcp add cusp --url ${url} \\
  --bearer-token-env-var CUSP_API_KEY`;
export const geminiMcp = (url = mcpUrl) => `gemini mcp add --transport http cusp ${url} \\
  --header "Authorization: Bearer $CUSP_API_KEY"`;
export const mcpJson = (typed: boolean, url = mcpUrl, key = "cusp_sk_...") =>
  JSON.stringify({ mcpServers: { cusp: { ...(typed ? { type: "http" } : {}), url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);

const NPM = "npm install openai, any version. Only the base URL and the key change.";
const PIP = "pip install openai. Only the base URL and the key change.";

/** One request, every way to make it: the first thing a developer sees. */
export const callSamples: CodeSample[] = [
  { id: "ts", label: "TypeScript", lang: "ts", mark: [4], caption: NPM, code: tsCall() },
  { id: "py", label: "Python", lang: "py", mark: [5], caption: PIP, code: pyCall() },
  { id: "curl", label: "curl", lang: "sh", mark: [1], caption: "Nothing to install.", code: curlCall() },
  { id: "mcp", label: "MCP", lang: "sh", caption: "Claude Code shown; Codex, Cursor, Gemini CLI and any MCP client take the same address.", code: claudeMcp() },
  { id: "prompt", label: "Agent prompt", lang: "text", wrap: true, caption: "Paste into any agent that can read a URL and run a command.", code: agentPrompt },
];

export const streamSamples: CodeSample[] = [
  { id: "ts", label: "TypeScript", lang: "ts", code: tsStream() },
  { id: "py", label: "Python", lang: "py", code: pyStream() },
  { id: "curl", label: "curl", lang: "sh", code: curlCall({ stream: true }) },
];

export const mcpSamples: CodeSample[] = [
  { id: "claude", label: "Claude Code", lang: "sh", code: claudeMcp() },
  { id: "codex", label: "Codex", lang: "sh", caption: "Codex reads the key from CUSP_API_KEY on every call.", code: codexMcp() },
  { id: "cursor", label: "Cursor", lang: "json", caption: "In ~/.cursor/mcp.json, or the project's .cursor/mcp.json.", code: mcpJson(false) },
  { id: "gemini", label: "Gemini CLI", lang: "sh", code: geminiMcp() },
  { id: "any", label: "Any MCP client", lang: "json", caption: "Streamable HTTP, stateless.", code: mcpJson(true) },
];

const cloneAgents = `git clone ${repoUrl} && cd cusp-market
npm ci --prefix sdk && npm ci --prefix agents`;

export const x402Run = `${cloneAgents}

CUSP_WALLET=wallet.json npx --prefix agents tsx agents/examples/x402-agent.ts \\
  --max-usdc 0.01 --max-tokens 128 "Name three uses of a signed receipt."`;

export const cloneSdk = `git clone ${repoUrl} && cd cusp-market/sdk
npm ci`;
