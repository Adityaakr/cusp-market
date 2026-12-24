#!/usr/bin/env node
/**
 * A stub inference engine that speaks Ollama's API, for installer tests, local proofs and CI, where no real model
 * may run. It answers like Ollama serving one pinned catalogue build, so `cusp-node init` matches it to the gateway's
 * manifest and `cusp-node start` connects, and it returns deterministic OpenAI-compatible chat completions (plain or
 * streamed, with usage) so requests can be served end to end. No dependencies: runs on any Node.js 18+.
 *
 *   node node/install/test/stub-engine.mjs [--port 11434] [--host 127.0.0.1] [--model hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M]
 *
 * `node/install/test/bin/ollama` is the matching `ollama` command: `ollama create` against this server.
 *
 * Environment: STUB_PORT, STUB_HOST, STUB_MODEL (same meaning as the flags).
 */
import { createServer } from "node:http";

const flag = (name, env, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : process.env[env] || dflt;
};
const PORT = Number(flag("port", "STUB_PORT", "11434"));
const HOST = flag("host", "STUB_HOST", "127.0.0.1");
const MODEL = flag("model", "STUB_MODEL", "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M");
const QUANT = MODEL.includes(":") ? MODEL.split(":").pop() : "unknown";
const VERSION = "0.40.25";

/** Models made with `ollama create` (POST /api/create here): name to the file or model it came from. */
const created = new Map();
const names = () => [MODEL, ...created.keys()];

/** Deterministic reply: the same request always gets the same words, and usage counts them. */
function reply(body) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  const last = msgs.length ? String(msgs[msgs.length - 1].content ?? "") : String(body.prompt ?? "");
  const words = ["stub", "engine", "reply", "to:", ...last.split(/\s+/).filter(Boolean).slice(0, 12)];
  const max = Number(body.max_tokens ?? body.max_completion_tokens ?? 64);
  const out = words.slice(0, Math.max(1, Math.min(max, words.length)));
  const promptTokens = msgs.reduce((n, m) => n + String(m.content ?? "").split(/\s+/).filter(Boolean).length + 4, 0) || 1;
  return { out, usage: { prompt_tokens: promptTokens, completion_tokens: out.length, total_tokens: promptTokens + out.length } };
}

function json(res, code, body) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let s = "";
  for await (const c of req) s += c;
  try {
    return s ? JSON.parse(s) : {};
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  const id = `chatcmpl-stub-${Date.now().toString(36)}`;
  const now = Math.floor(Date.now() / 1000);
  if (req.method === "GET" && path === "/") return res.end("Ollama is running");
  if (req.method === "GET" && path === "/api/version") return json(res, 200, { version: VERSION });
  if (req.method === "GET" && path === "/api/tags") {
    return json(res, 200, { models: names().map((n) => ({ name: n, model: n, size: created.get(n)?.size ?? 0, digest: "stub", details: { format: "gguf", family: created.has(n) ? "llama" : "qwen3", quantization_level: created.has(n) ? "Q4_K_M" : QUANT } })) });
  }
  if (req.method === "POST" && path === "/api/show") {
    const c = created.get((await readBody(req))?.model);
    if (c) return json(res, 200, { modelfile: `# stub\nFROM ${c.from}\n`, model_info: { "general.architecture": "llama", "llama.context_length": 8192 }, capabilities: ["completion"], details: { quantization_level: "Q4_K_M" } });
    return json(res, 200, { model_info: { "general.architecture": "qwen3", "qwen3.context_length": 32768 }, capabilities: ["completion", "tools"], details: { quantization_level: QUANT } });
  }
  if (req.method === "POST" && path === "/api/create") {
    const b = await readBody(req);
    if (!b?.model || !b.from) return json(res, 400, { error: "model and from are required" });
    created.set(b.model, { from: created.get(b.from)?.from ?? b.from, size: Number(b.size ?? 0) });
    return json(res, 200, { status: "success" });
  }
  if (req.method === "DELETE" && path === "/api/delete") {
    created.delete((await readBody(req))?.model);
    return json(res, 200, {});
  }
  if (req.method === "GET" && path === "/api/ps") return json(res, 200, { models: [...created.keys()].map((n) => ({ name: n, size: 64 * 1024 * 1024 })) });
  if (req.method === "POST" && path === "/api/pull") {
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(`${JSON.stringify({ status: "pulling manifest" })}\n`);
    return res.end(`${JSON.stringify({ status: "success" })}\n`);
  }
  if (req.method === "GET" && path === "/v1/models") return json(res, 200, { object: "list", data: names().map((n) => ({ id: n, object: "model", created: now, owned_by: "library" })) });
  if (req.method === "POST" && path === "/v1/chat/completions") {
    const body = await readBody(req);
    if (!body) return json(res, 400, { error: { message: "invalid JSON" } });
    // As Ollama answers when a model does not fit: a file whose name says so cannot load.
    if (created.get(body.model)?.from.includes("cannot-load")) return json(res, 500, { error: { message: "model requires more system memory (15.2 GiB) than is available (9.8 GiB)" } });
    const { out, usage } = reply(body);
    const model = body.model || MODEL;
    if (!body.stream) {
      return json(res, 200, { id, object: "chat.completion", created: now, model, choices: [{ index: 0, message: { role: "assistant", content: out.join(" ") }, finish_reason: "stop" }], usage });
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    send({ id, object: "chat.completion.chunk", created: now, model, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
    out.forEach((w, i) => send({ id, object: "chat.completion.chunk", created: now, model, choices: [{ index: 0, delta: { content: i ? ` ${w}` : w }, finish_reason: null }] }));
    send({ id, object: "chat.completion.chunk", created: now, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    if (body.stream_options?.include_usage) send({ id, object: "chat.completion.chunk", created: now, model, choices: [], usage });
    return res.end("data: [DONE]\n\n");
  }
  json(res, 404, { error: { message: `stub engine: no route ${req.method} ${path}` } });
});

server.listen(PORT, HOST, () => process.stdout.write(`stub engine (Ollama API, model ${MODEL}) on http://${HOST}:${PORT}\n`));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => server.close(() => process.exit(0)));
