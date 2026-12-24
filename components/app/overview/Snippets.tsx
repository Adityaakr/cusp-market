"use client";

/** Copyable code for the current gateway and model: OpenAI SDK, curl, Python, AI SDK, MCP, environment. */
import { useState } from "react";
import { aiSdk, curl, envVars, mcpConfig, openaiTs, python, type SnippetInput } from "@/lib/cusp/snippets";
import { useCopy } from "../api";
import { CodeBlock, Segmented } from "../ui";

const KINDS = {
  ts: { label: "OpenAI SDK", file: "index.ts", make: openaiTs },
  curl: { label: "curl", file: "shell", make: curl },
  py: { label: "Python", file: "main.py", make: python },
  ai: { label: "AI SDK", file: "agent.ts", make: aiSdk },
  mcp: { label: "MCP", file: "mcp.json", make: mcpConfig },
  env: { label: "Env", file: ".env", make: envVars },
} as const;
type Kind = keyof typeof KINDS;

export function Snippets({ input, kinds = ["ts", "curl", "py", "ai", "mcp", "env"] }: { input: SnippetInput; kinds?: Kind[] }) {
  const [kind, setKind] = useState<Kind>(kinds[0]!);
  const copy = useCopy();
  const k = KINDS[kind];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
      <Segmented label="Code sample" value={kind} onChange={setKind} options={kinds.map((v) => ({ value: v, label: KINDS[v].label }))} />
      <CodeBlock code={k.make(input)} label={k.file} onCopy={(c) => copy(c, `${k.label} sample copied`)} />
    </div>
  );
}
