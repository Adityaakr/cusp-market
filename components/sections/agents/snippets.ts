/**
 * Code samples for "Change one line, get a receipt": the shared samples (components/developers/samples.ts), asking for
 * the cheapest provider. `mark` is the one line that differs from a call to any other chat-completions endpoint.
 */
import { agentPrompt, claudeMcp, curlCall, exampleModel, pyCall, tsCall } from "@/components/developers/samples";
import type { CodeSample } from "@/components/ui/code/CodeWindow";

export { exampleModel };

const ask = { prompt: "Summarise this ticket: checkout fails on Safari.", provider: { sort: "price", min_tier: "signed" } };

export const snippets: CodeSample[] = [
  { id: "ts", label: "TypeScript", lang: "ts", mark: [4], code: tsCall(ask) },
  { id: "py", label: "Python", lang: "py", mark: [5], code: pyCall(ask) },
  { id: "curl", label: "curl", lang: "sh", mark: [1], code: curlCall(ask) },
  { id: "mcp", label: "MCP", lang: "sh", mark: [1], caption: "Claude Code shown. Codex, Cursor, Gemini CLI and any MCP client take the same address; nothing to install.", code: claudeMcp() },
  { id: "prompt", label: "Agent prompt", lang: "text", wrap: true, caption: "Paste into any agent that can read a URL and run a command.", code: agentPrompt },
];
