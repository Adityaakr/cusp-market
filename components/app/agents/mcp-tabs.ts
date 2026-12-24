/** The hosted MCP server, one tab per client. With a key, the lines carry it (CodePanel masks it); without one, they
 *  read it from CUSP_API_KEY. */
import { claudeMcp, codexMcp, geminiMcp, mcpJson } from "@/components/developers/samples";
import type { CodeTab } from "./CodeTabs";

export function mcpTabs(url: string, key?: string | null): CodeTab[] {
  const fill = (s: string) => (key ? s.replace("$CUSP_API_KEY", key) : s);
  return [
    { label: "Claude Code", kind: "terminal", lang: "sh", code: fill(claudeMcp(url)) },
    { label: "Codex", kind: "terminal", lang: "sh", code: `${key ? `export CUSP_API_KEY=${key}\n` : ""}${codexMcp(url)}` },
    { label: "Cursor", kind: "file", lang: "json", code: mcpJson(false, url, key ?? undefined) },
    { label: "Gemini CLI", kind: "terminal", lang: "sh", code: fill(geminiMcp(url)) },
    { label: "Any MCP client", kind: "file", lang: "json", code: mcpJson(true, url, key ?? undefined) },
  ];
}
