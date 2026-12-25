/**
 * CUSP as the model in a LangGraph agent (@langchain/langgraph): a two-node graph, the model and its tools, looping
 * until the model answers. The model is an open-weight one served by a CUSP provider through CUSP's chat completions
 * endpoint, on a key that may spend at most CUSP_CAP_MICRO, and every answer's receipt is checked afterwards.
 *
 *   npm run langgraph            # CUSP_WALLET=~/wallet.json, or CUSP_API_KEY=cusp_sk_..., or neither (throwaway wallet)
 *   npm run langgraph -- --json  # print the report as JSON
 */
import { AIMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { END, MessagesAnnotation, START, StateGraph } from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { ChatOpenAICompletions } from "@langchain/openai";
import { z } from "zod";

import { liveModels, QUESTION, runExample } from "./cusp";

await runExample("langgraph", async (cusp) => {
  const tools = [
    tool(async () => liveModels(cusp.baseUrl), {
      name: "cusp_live_models",
      description: "The models with a provider online on CUSP right now, with prices in USDC per 1M tokens.",
      schema: z.object({}),
    }),
  ];
  const model = new ChatOpenAICompletions({ model: cusp.model, apiKey: cusp.key, maxTokens: cusp.maxTokens, configuration: { baseURL: cusp.openaiBaseUrl, fetch: cusp.fetch } }).bindTools(tools);

  const graph = new StateGraph(MessagesAnnotation)
    .addNode("agent", async (state) => ({ messages: [await model.invoke(state.messages)] }))
    .addNode("tools", new ToolNode(tools))
    .addEdge(START, "agent")
    .addConditionalEdges("agent", (state) => ((state.messages.at(-1) as AIMessage).tool_calls?.length ? "tools" : END))
    .addEdge("tools", "agent")
    .compile();

  const out = await graph.invoke(
    { messages: [new SystemMessage("You answer questions about the CUSP inference marketplace. Call a tool when the answer needs live data. Be brief."), new HumanMessage(QUESTION)] },
    { recursionLimit: 8 },
  );
  const last = out.messages.at(-1);
  return typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? null);
});
