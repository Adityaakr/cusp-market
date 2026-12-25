/**
 * CUSP as the model behind an agent built with `@openai/agents`, the Agents SDK. The agent's own reasoning runs
 * on an open-weight model served by a CUSP provider, through CUSP's chat completions endpoint, on a key that may spend
 * at most CUSP_CAP_MICRO; it calls a tool, answers, and every answer's receipt is checked afterwards.
 *
 *   npm run openai-agents            # CUSP_WALLET=~/wallet.json, or CUSP_API_KEY=cusp_sk_..., or neither (throwaway wallet)
 *   npm run openai-agents -- --json  # print the report as JSON
 */
import { Agent, OpenAIChatCompletionsModel, run, setTracingDisabled, tool } from "@openai/agents";
import OpenAI from "openai";
import { z } from "zod";

import { liveModels, QUESTION, runExample } from "./cusp";

// Traces would otherwise be sent to the SDK vendor's own service; CUSP keeps its own record of each request.
setTracingDisabled(true);

await runExample("openai-agents", async (cusp) => {
  const client = new OpenAI({ baseURL: cusp.openaiBaseUrl, apiKey: cusp.key, fetch: cusp.fetch });
  const agent = new Agent({
    name: "CUSP price scout",
    instructions: "You answer questions about the CUSP inference marketplace. Call a tool when the answer needs live data. Be brief.",
    model: new OpenAIChatCompletionsModel(client, cusp.model),
    modelSettings: { maxTokens: cusp.maxTokens },
    tools: [
      tool({
        name: "cusp_live_models",
        description: "The models with a provider online on CUSP right now, with prices in USDC per 1M tokens.",
        parameters: z.object({}),
        execute: async () => liveModels(cusp.baseUrl),
      }),
    ],
  });
  const result = await run(agent, QUESTION, { maxTurns: 4 });
  return result.finalOutput;
});
