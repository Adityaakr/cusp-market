"use client";

/** Copyable code for the current gateway and model, from the samples the docs use (components/developers/samples.ts). */
import { claudeMcp, curlCall, pyCall, tsCall } from "@/components/developers/samples";
import { aiSdk, type SnippetInput } from "@/lib/cusp/snippets";
import { CodeTabs, type CodeTab } from "../agents/CodeTabs";

const KINDS = {
  ts: (o: SnippetInput): CodeTab => ({ label: "TypeScript", kind: "file", lang: "ts", note: "npm install openai", code: tsCall({ ...o, apiUrl: o.baseUrl }) }),
  py: (o: SnippetInput): CodeTab => ({ label: "Python", kind: "file", lang: "py", note: "pip install openai", code: pyCall({ ...o, apiUrl: o.baseUrl }) }),
  curl: (o: SnippetInput): CodeTab => ({ label: "curl", kind: "terminal", lang: "sh", code: curlCall({ ...o, apiUrl: o.baseUrl }) }),
  ai: (o: SnippetInput): CodeTab => ({ label: "AI SDK", kind: "file", lang: "ts", note: "npm install ai @ai-sdk/openai-compatible", code: aiSdk(o) }),
  mcp: (o: SnippetInput): CodeTab => ({ label: "MCP", kind: "terminal", lang: "sh", note: "For Claude Code. The Agents page has the line for every other client.", code: claudeMcp(`${o.baseUrl}/mcp`) }),
} as const;
type Kind = keyof typeof KINDS;

export function Snippets({ input, kinds = ["ts", "py", "curl", "mcp"] }: { input: SnippetInput; kinds?: Kind[] }) {
  return <CodeTabs label="Code sample" tabs={kinds.map((k) => KINDS[k](input))} />;
}
