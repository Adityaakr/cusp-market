/**
 * A code sample for another model. Samples are written for the static example model (samples.ts); the picker rewrites
 * them: the model id, thinking turned off for a model with a switch (Qwen3), and streaming, or room to think, for one
 * that always thinks first (gpt-oss, or whatever Auto picks), so the copied code answers instead of looking stuck or coming back empty.
 */
import { curlCall, curlQuote, exampleModel, pyCall, pyStream, tsCall, tsStream, type SampleOptions } from "./samples";
import type { Thinking } from "./model-choice";

type Make = (o?: SampleOptions) => string;
const curlStream: Make = (o) => curlCall({ ...o, stream: true });

/** Each generated sample, and its form for a model that always thinks. */
const GENERATED: { make: Make; thinks: Make }[] = [
  { make: tsCall, thinks: tsStream },
  { make: pyCall, thinks: pyStream },
  { make: curlCall, thinks: curlStream },
  { make: tsStream, thinks: tsStream },
  { make: pyStream, thinks: pyStream },
  { make: curlStream, thinks: curlStream },
  { make: curlQuote, thinks: curlQuote },
];
const plain = new Map(GENERATED.map((g) => [g.make(), g]));

/** The MCP line adds the server, which serves every model; the picked one goes in the question to ask next. */
export const mcpWith = (code: string, model: string) => (code.startsWith("claude mcp add") ? `${code}\nclaude "Use cusp_chat with model ${model} to say hello in five words, and show me the receipt."` : code);

/** Room for a model that always thinks to reach its answer. */
const ROOM = 1024;

/** Whether the picker has anything to change here: requests, not the JSON of an example answer. */
export const takesModel = (s: { code: string; lang: string }) => s.lang !== "json" && s.code.includes(exampleModel);

export function forModel(code: string, model: string, thinking: Thinking): string {
  if (model === exampleModel) return code;
  const always = thinking === "always" || thinking === "auto";
  const switchable = thinking === "switch" || thinking === "auto";
  const known = plain.get(code);
  if (known) return (always ? known.thinks : known.make)({ model });
  let out = code.replaceAll(exampleModel, model);
  // `model: "x",` or `"model": "x",` on its own line: the request's other fields go beside it.
  if (switchable && out.includes("extra_body={")) out = out.replace("extra_body={", 'extra_body={"reasoning": {"effort": "none"}, ');
  else if (switchable)
    out = out.replace(/^([ \t]*)("?)model\2: "[^"]+",$/m, (line, indent: string, q: string) => `${line}\n${indent}${q ? '"reasoning": {"effort":"none"},' : 'reasoning: { effort: "none" },'}`);
  if (always) out = out.replace(/\bmax_tokens("?): (\d+)/g, (all, q: string, n: string) => (Number(n) < ROOM ? `max_tokens${q}: ${ROOM}` : all));
  return out;
}

/** What a rewritten sample does about thinking: nothing to say (it reads a price or a list, `curl -s`), handled, or not (the call it uses
 *  has no such field). */
export function thinkingIn(code: string): "none" | "handled" | "unhandled" {
  if (!/\bmessages\b/.test(code) || /^curl -s /.test(code)) return "none";
  return /reasoning"?: ?\{|stream"?[:=] ?true|max_tokens"?: (?:1024|[2-9]\d{3})/i.test(code) || !/max_tokens|maxTokens/i.test(code) ? "handled" : "unhandled";
}

/** The marked "changed" lines of a sample after it was rewritten: the one that sets the base URL. */
export function markFor(code: string): number[] {
  const at = code.split("\n").findIndex((l) => /baseURL:|base_url=|^curl /.test(l));
  return at < 0 ? [] : [at + 1];
}
