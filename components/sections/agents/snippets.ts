/**
 * Code samples for "Change one line, get a receipt": the shared samples (components/developers/samples.ts), asking for
 * the cheapest provider. `mark` is the one line that differs from a call to any other chat-completions endpoint. They
 * use the tall layout (no line wider than the panel) and run to about the same length, so every tab fills the window.
 */
import { agentPrompt, autoModel, base, claudeMcp, curlCall, mcpUrl, pyCall, tsCall } from "@/components/developers/samples";
import type { CodeSample } from "@/components/ui/code/CodeWindow";

const ask = { prompt: "Summarise this support ticket.", provider: { sort: "price", min_tier: "signed" }, tall: true };

const mcp = `${claudeMcp()}

# Your agent now has the cusp tools, among them:
#   cusp_models     every open model, with live prices
#   cusp_providers  who is online, by model
#   cusp_quote      the price of a request, before it runs
#   cusp_chat       one answer, its receipt checked
#   cusp_budget     what the key may still spend
#   cusp_verify_receipt   check any receipt again

claude mcp list   # cusp shows as connected

claude "Use cusp_chat to summarise this support ticket, \\
  cheapest signed provider, and show me the receipt."`;

const prompt = `${agentPrompt}

For every request:
- send it to ${base} with model ${autoModel}
- route it to the cheapest provider that signs its receipts
- check the receipt before you use the answer
- when I say it is urgent, route by speed instead of price
- keep a log of what each call cost and who served it

If a receipt does not check out, drop that answer and tell me.
If you can use MCP, connect to ${mcpUrl} instead of calling the API by hand.
When the cap is close, stop and ask me before spending more.`;

/** The answer, then the cusp object: who served it, the tier, the cost and the signed receipt. */
const curl = `${curlCall(ask).replace(/'$/, "' \\")}\n  | jq '.choices[0].message.content, .cusp'`;

export const snippets: CodeSample[] = [
  { id: "ts", label: "TypeScript", lang: "ts", mark: [4], code: tsCall(ask) },
  { id: "py", label: "Python", lang: "py", mark: [5], code: pyCall(ask) },
  { id: "curl", label: "curl", lang: "sh", mark: [1], code: curl },
  { id: "mcp", label: "MCP", lang: "sh", mark: [1], caption: "Claude Code shown. Codex, Cursor, Gemini CLI and any MCP client take the same address; nothing to install.", code: mcp },
  { id: "prompt", label: "Agent prompt", lang: "text", wrap: true, caption: "Paste into any agent that can read a URL and run a command.", code: prompt },
];
