/**
 * CUSP as a provider for the Vercel AI SDK (`ai`, v7) through `@ai-sdk/openai-compatible`. `generateText` runs a
 * tool loop on an open-weight model served by a CUSP provider, on a key that may spend at most CUSP_CAP_MICRO, and
 * every answer's receipt is checked afterwards.
 *
 *   npm run vercel-ai-sdk            # CUSP_WALLET=~/wallet.json, or CUSP_API_KEY=cusp_sk_..., or neither (throwaway wallet)
 *   npm run vercel-ai-sdk -- --json  # print the report as JSON
 */
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, isStepCount, tool } from "ai";
import { z } from "zod";

import { liveModels, QUESTION, runExample } from "./cusp";

await runExample("vercel-ai-sdk", async (cusp) => {
  const provider = createOpenAICompatible({ name: "cusp", baseURL: cusp.openaiBaseUrl, apiKey: cusp.key, fetch: cusp.fetch });
  const result = await generateText({
    model: provider(cusp.model),
    system: "You answer questions about the CUSP inference marketplace. Call a tool when the answer needs live data. Be brief.",
    prompt: QUESTION,
    maxOutputTokens: cusp.maxTokens,
    tools: {
      cusp_live_models: tool({
        description: "The models with a provider online on CUSP right now, with prices in USDC per 1M tokens.",
        inputSchema: z.object({}),
        execute: async () => liveModels(cusp.baseUrl),
      }),
    },
    stopWhen: isStepCount(4),
  });
  return result.text;
});
