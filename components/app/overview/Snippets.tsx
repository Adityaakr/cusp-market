"use client";

/** Copyable code for the current gateway and model, from the samples the docs use (components/developers/samples.ts).
 *  With `models`, a picker sits on top and the code follows it; without, the code is for the one model given. */
import type { ReactNode } from "react";
import { ModelBar } from "@/components/developers/ModelBar";
import barStyles from "@/components/developers/ModelBar.module.css";
import { useModelChoice } from "@/components/developers/model-choice";
import { mcpWith } from "@/components/developers/model-samples";
import { claudeMcp, curlCall, pyCall, pyStream, tsCall, tsStream } from "@/components/developers/samples";
import type { ApiModel } from "@/lib/cusp/api-types";
import { aiSdk, type SnippetInput } from "@/lib/cusp/snippets";
import { CodeTabs, type CodeTab } from "../agents/CodeTabs";

/** `stream`: for a model that always thinks first, so the answer shows as it is made. */
type Input = SnippetInput & { stream?: boolean };

const KINDS = {
  ts: (o: Input): CodeTab => ({ label: "TypeScript", kind: "file", lang: "ts", note: "npm install openai", code: (o.stream ? tsStream : tsCall)({ ...o, apiUrl: o.baseUrl }) }),
  py: (o: Input): CodeTab => ({ label: "Python", kind: "file", lang: "py", note: "pip install openai", code: (o.stream ? pyStream : pyCall)({ ...o, apiUrl: o.baseUrl }) }),
  curl: (o: Input): CodeTab => ({ label: "curl", kind: "terminal", lang: "sh", code: curlCall({ ...o, apiUrl: o.baseUrl }) }),
  ai: (o: Input): CodeTab => ({ label: "AI SDK", kind: "file", lang: "ts", note: "npm install ai @ai-sdk/openai-compatible", code: aiSdk(o) }),
  mcp: (o: Input): CodeTab => ({ label: "MCP", kind: "terminal", lang: "sh", note: "For Claude Code. The Agents page has the line for every other client.", code: mcpWith(claudeMcp(`${o.baseUrl}/mcp`), o.model) }),
} as const;
type Kind = keyof typeof KINDS;

const DEFAULT_KINDS: Kind[] = ["ts", "py", "curl", "mcp"];

export function Snippets({ input, kinds = DEFAULT_KINDS }: { input: Input; kinds?: Kind[] }): ReactNode {
  return <CodeTabs label="Code sample" tabs={kinds.map((k) => KINDS[k](input))} />;
}

/** The same samples with a picker of the live models; the pick is remembered across the app, the docs and /agents. */
export function ModelSnippets({ input, models, kinds }: { input: Omit<SnippetInput, "model">; models: ApiModel[] | null; kinds?: Kind[] }) {
  const choice = useModelChoice(models);
  return (
    <div className={barStyles.stack}>
      <ModelBar choice={choice} />
      <Snippets input={{ ...input, model: choice.id, stream: choice.thinking === "always" || choice.thinking === "auto" }} kinds={kinds} />
    </div>
  );
}
