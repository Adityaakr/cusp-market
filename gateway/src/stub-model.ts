/**
 * STUB MODEL SERVER, for local runs only. Serves an OpenAI-compatible /v1/chat/completions from the deterministic
 * stub generator in shared/stub-llm.ts. It is not a language model: every completion starts with "[stub]", every
 * response carries `x-cusp-stub: true` and `system_fingerprint: "cusp-stub-..."`.
 *
 *   tsx src/stub-model.ts --port 18101 --model cusp-stub/llama-3.1-8b-instruct --weights llama-3.1-8b-instruct
 *
 * `--weights` is the label whose hash the node "loads". Run it with a different label than the registry's to
 * simulate a provider substituting a cheaper model. Test controls, each simulating a real backend behaviour:
 *   --tps N            generate at N tokens per second (a long answer takes real time)
 *   --context N        answer 400 "context length exceeded" past N tokens, as vLLM does
 *   --inflate-usage N  report N more prompt tokens than were used (an over-billing relay)
 */
import { randomBytes } from "node:crypto";

import { flags, need, serve, sleep } from "./shared/http";
import { STUB_DEFAULT_TOKENS, stubComplete, stubWeightsHash } from "./shared/stub-llm";

const f = flags();
const port = Number(need(f, "port", "STUB_PORT"));
const model = need(f, "model", "STUB_MODEL");
const weightsLabel = f.weights ?? model;
const weightsHash = stubWeightsHash(weightsLabel);
const latencyMs = Number(f["latency-ms"] ?? 40);
const tps = f.tps ? Number(f.tps) : null;
const context = f.context ? Number(f.context) : null;
const inflate = Number(f["inflate-usage"] ?? 0);
let mode: "ok" | "down" = "ok";

await serve(
  port,
  "127.0.0.1",
  {
    "GET /health": () => ({ status: mode === "ok" ? 200 : 503, json: { ok: mode === "ok", stub: true, model, weightsHash } }),
    "GET /v1/models": () => ({ json: { object: "list", data: [{ id: model, object: "model", owned_by: "cusp-stub" }] } }),
    // Test control: simulate an outage without killing the process.
    "POST /admin/mode": (_req, body) => {
      mode = (JSON.parse(body) as { mode: "ok" | "down" }).mode;
      return { json: { mode } };
    },
    "POST /v1/chat/completions": async (_req, body) => {
      if (mode === "down") return { status: 503, json: { error: { message: "stub model is down (simulated outage)", type: "unavailable" } } };
      const r = JSON.parse(body) as { model: string; messages: { role: string; content: string }[]; max_tokens?: number; temperature?: number; seed?: number };
      if (r.model !== model) return { status: 404, json: { error: { message: `this stub serves ${model}, not ${r.model}`, type: "model_not_found" } } };
      const out = stubComplete(weightsHash, r);
      if (context !== null && out.promptTokens + (r.max_tokens ?? STUB_DEFAULT_TOKENS) > context) {
        return { status: 400, json: { error: { message: `context length exceeded: ${out.promptTokens} prompt tokens plus max_tokens over ${context}`, type: "invalid_request_error" } } };
      }
      await sleep(tps ? Math.max(latencyMs, Math.round((out.completionTokens / tps) * 1000)) : latencyMs);
      return {
        headers: { "x-cusp-stub": "true" },
        json: {
          id: `chatcmpl-stub-${randomBytes(6).toString("hex")}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model,
          system_fingerprint: `cusp-stub-${weightsHash.slice(0, 12)}`,
          choices: [{ index: 0, message: { role: "assistant", content: out.content }, finish_reason: "length" }],
          usage: { prompt_tokens: out.promptTokens + inflate, completion_tokens: out.completionTokens, total_tokens: out.promptTokens + inflate + out.completionTokens },
        },
      };
    },
  },
  "stub-model",
);
console.log(
  `[stub-model] STUB (not a real LLM) ${model} weights=${weightsLabel} (${weightsHash.slice(0, 12)}…) on http://127.0.0.1:${port}` +
    `${tps ? `, ${tps} tok/s` : ""}${context ? `, context ${context}` : ""}${inflate ? `, INFLATES usage by ${inflate}` : ""}`,
);
