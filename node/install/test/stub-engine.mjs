#!/usr/bin/env node
/**
 * A stub inference engine that speaks Ollama's API, for installer tests, local proofs and CI, where no real model
 * may run. It answers like Ollama serving one pinned catalogue build, so `cusp-node init` matches it to the gateway's
 * manifest and `cusp-node start` connects, and it returns deterministic OpenAI-compatible chat completions (plain or
 * streamed, with usage) so requests can be served end to end. No dependencies: runs on any Node.js 18+.
 *
 *   node node/install/test/stub-engine.mjs [--port 11434] [--host 127.0.0.1] [--model hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M]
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
  const created = Math.floor(Date.now() / 1000);
  if (req.method === "GET" && path === "/") return res.end("Ollama is running");
  if (req.method === "GET" && path === "/api/version") return json(res, 200, { version: VERSION });
  if (req.method === "GET" && path === "/api/tags") {
    return json(res, 200, { models: [{ name: MODEL, model: MODEL, size: 0, digest: "stub", details: { format: "gguf", family: "qwen3", quantization_level: QUANT } }] });
  }
  if (req.method === "POST" && path === "/api/show") {
    return json(res, 200, { model_info: { "general.architecture": "qwen3", "qwen3.context_length": 32768 }, capabilities: ["completion", "tools"], details: { quantization_level: QUANT } });
  }
  if (req.method === "POST" && path === "/api/pull") {
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(`${JSON.stringify({ status: "pulling manifest" })}\n`);
    return res.end(`${JSON.stringify({ status: "success" })}\n`);
  }
  if (req.method === "GET" && path === "/v1/models") return json(res, 200, { object: "list", data: [{ id: MODEL, object: "model", created, owned_by: "library" }] });
  if (req.method === "POST" && path === "/v1/chat/completions") {
    const body = await readBody(req);
    if (!body) return json(res, 400, { error: { message: "invalid JSON" } });
    const { out, usage } = reply(body);
    const model = body.model || MODEL;
    if (!body.stream) {
      return json(res, 200, { id, object: "chat.completion", created, model, choices: [{ index: 0, message: { role: "assistant", content: out.join(" ") }, finish_reason: "stop" }], usage });
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    send({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
    out.forEach((w, i) => send({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { content: i ? ` ${w}` : w }, finish_reason: null }] }));
    send({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    if (body.stream_options?.include_usage) send({ id, object: "chat.completion.chunk", created, model, choices: [], usage });
    return res.end("data: [DONE]\n\n");
  }
  json(res, 404, { error: { message: `stub engine: no route ${req.method} ${path}` } });
});

server.listen(PORT, HOST, () => process.stdout.write(`stub engine (Ollama API, model ${MODEL}) on http://${HOST}:${PORT}\n`));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => server.close(() => process.exit(0)));
