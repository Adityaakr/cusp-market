// The OpenAI SDK pointed at CUSP, then the receipt on the final usage chunk checked with @cusp/sdk.
import OpenAI from "openai";

import { checkChunks } from "../src/response";

const openai = new OpenAI({ baseURL: `${process.env.CUSP_API_URL ?? "https://cusp-api.08quant.workers.dev"}/v1`, apiKey: process.env.CUSP_API_KEY });
const request = { model: process.env.CUSP_MODEL ?? "openai/gpt-oss-20b", messages: [{ role: "user" as const, content: "Say hi in five words." }], max_tokens: 64 };
const chunks: unknown[] = [];
for await (const chunk of await openai.chat.completions.create({ ...request, stream: true, stream_options: { include_usage: true } })) {
  chunks.push(chunk);
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}
const check = checkChunks(chunks, { request });
console.log(`\nreceipt ${check.ok ? "checks out" : "FAILED"} (${check.cusp?.tier}, ${check.cusp?.costMicro} micro-USDC from ${check.cusp?.provider})`);
process.exit(check.ok ? 0 : 1);
