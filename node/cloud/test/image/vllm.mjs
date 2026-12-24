#!/usr/bin/env node
/**
 * A stand-in for the `vllm` command, for testing the GPU image without a GPU or a model. It takes the arguments
 * cusp-gpu-node passes, refuses connections for STUB_LOAD_MS as vLLM does while it loads, then answers like vLLM.
 * STUB_EXIT=1 makes it crash at once.
 */
import { createServer } from "node:http";

const args = process.argv.slice(2);
const get = (f) => args[args.indexOf(f) + 1];
if (args[0] !== "serve" || !args[1] || !get("--revision")) {
  console.error("stub vllm: expected `serve <model> --revision <commit> …`");
  process.exit(2);
}
if (process.env.STUB_EXIT) {
  console.error("stub vllm: out of memory");
  process.exit(Number(process.env.STUB_EXIT));
}
if (process.env.CUSP_RECEIPT_KEY) console.error("stub vllm: LEAK the receipt key reached the engine");
const model = get("--served-model-name");
const maxLen = Number(get("--max-model-len"));
const json = (res, body) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(body)));

const server = createServer(async (req, res) => {
  if (req.url === "/version") return json(res, { version: "0.35.0-stub" });
  if (req.url === "/v1/models") return json(res, { object: "list", data: [{ id: model, object: "model", owned_by: "vllm", root: args[1], max_model_len: maxLen }] });
  if (req.url !== "/v1/chat/completions") return void res.writeHead(404).end();
  let raw = "";
  for await (const c of req) raw += c;
  const body = JSON.parse(raw);
  const words = String(body.messages.at(-1).content).split(" ").slice(0, body.max_tokens ?? 64);
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (x) => res.write(`data: ${JSON.stringify({ id: "stub", object: "chat.completion.chunk", created: 1, model, ...x })}\n\n`);
  send({ choices: [{ index: 0, delta: { role: "assistant" } }] });
  for (const w of words) {
    send({ choices: [{ index: 0, delta: { content: `${w} ` } }] });
    await new Promise((r) => setTimeout(r, Number(process.env.STUB_TOKEN_MS ?? 5)));
  }
  send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  send({ choices: [], usage: { prompt_tokens: 7, completion_tokens: words.length, total_tokens: 7 + words.length } });
  res.end("data: [DONE]\n\n");
});
setTimeout(() => server.listen(Number(get("--port")), get("--host")), Number(process.env.STUB_LOAD_MS ?? 1500));
