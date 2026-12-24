/**
 * Tool-call checks in the style of Moonshot's K2 Vendor Verifier (MIT): send the same tool-use requests to the
 * candidate and to CUSP's reference deployment, then compare
 * - schema accuracy: every tool call names a declared tool and its arguments parse as JSON and validate against the
 *   tool's parameter schema;
 * - trigger agreement: on each case, whether the candidate called a tool (finish_reason "tool_calls") matches the
 *   reference;
 * - sanity: cases written to need a tool mostly trigger one, and cases that need none mostly do not.
 * Vendors that break the chat template or the tool parser fail here even when plain chat looks fine.
 */
import type { ChatResult } from "../api/client";
import type { Check } from "../api/contract";

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  items?: JsonSchema;
  additionalProperties?: boolean | JsonSchema;
}

/** A small JSON Schema validator: type, properties, required, enum, items, additionalProperties. */
export function validateSchema(value: unknown, s: JsonSchema, path = "$"): string[] {
  const errs: string[] = [];
  const types = s.type === undefined ? null : Array.isArray(s.type) ? s.type : [s.type];
  const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
  if (types) {
    const t = typeOf(value);
    const ok = types.some((x) => x === t || (x === "number" && t === "integer"));
    if (!ok) return [`${path}: expected ${types.join("|")}, got ${t}`];
  }
  if (s.enum && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errs.push(`${path}: not one of ${JSON.stringify(s.enum)}`);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const r of s.required ?? []) if (!(r in obj)) errs.push(`${path}.${r}: required`);
    for (const [k, v] of Object.entries(obj)) {
      const sub = s.properties?.[k];
      if (sub) errs.push(...validateSchema(v, sub, `${path}.${k}`));
      else if (s.additionalProperties === false) errs.push(`${path}.${k}: not allowed`);
    }
  }
  if (Array.isArray(value) && s.items) value.forEach((v, i) => errs.push(...validateSchema(v, s.items!, `${path}[${i}]`)));
  return errs;
}

const fn = (name: string, description: string, parameters: JsonSchema) => ({ type: "function", function: { name, description, parameters } });

export const TOOLS = [
  fn("get_weather", "Get the current weather for a city.", { type: "object", properties: { city: { type: "string" }, unit: { type: "string", enum: ["celsius", "fahrenheit"] } }, required: ["city"] }),
  fn("calculate", "Evaluate an arithmetic expression.", { type: "object", properties: { expression: { type: "string" } }, required: ["expression"] }),
  fn("search_web", "Search the web and return the top results.", { type: "object", properties: { query: { type: "string" }, max_results: { type: "integer" } }, required: ["query"] }),
  fn("create_event", "Create a calendar event.", { type: "object", properties: { title: { type: "string" }, date: { type: "string" }, attendees: { type: "array", items: { type: "string" } } }, required: ["title", "date"] }),
];

/**
 * Room for a model that thinks before it calls: Qwen3-8B on Ollama spends up to 443 tokens on these cases, and with 256
 * two of the five that need a tool were cut off while thinking.
 */
export const TOOL_MAX_TOKENS = 1024;

export interface ToolCase {
  id: string;
  /** Whether a careful model should call a tool. */
  expectCall: boolean;
  messages: { role: string; content: string }[];
}

export const TOOL_CASES: ToolCase[] = [
  { id: "weather", expectCall: true, messages: [{ role: "user", content: "What's the weather like in Lisbon right now, in celsius?" }] },
  { id: "calc", expectCall: true, messages: [{ role: "user", content: "Use the calculator: what is 48213 * 9177?" }] },
  { id: "search", expectCall: true, messages: [{ role: "user", content: "Search the web for the latest Rust release notes." }] },
  { id: "event", expectCall: true, messages: [{ role: "user", content: "Put a meeting called 'Budget review' on 2027-01-15 with alice@example.com and bob@example.com." }] },
  { id: "weather-2", expectCall: true, messages: [{ role: "user", content: "Should I bring an umbrella in Tokyo today? Check the weather." }] },
  { id: "chat", expectCall: false, messages: [{ role: "user", content: "Write a two-line poem about autumn." }] },
  { id: "fact", expectCall: false, messages: [{ role: "user", content: "What is the chemical symbol for gold?" }] },
  { id: "thanks", expectCall: false, messages: [{ role: "user", content: "Thanks, that's all for now!" }] },
];

export interface CaseResult {
  id: string;
  expectCall: boolean;
  called: boolean;
  schemaErrors: string[];
  ok: boolean;
}

export function judgeCase(c: ToolCase, r: ChatResult): CaseResult {
  const calls = r.assembled.tool_calls ?? [];
  const errs: string[] = [];
  for (const call of calls) {
    const tool = TOOLS.find((t) => t.function.name === call.function.name);
    if (!tool) {
      errs.push(`unknown tool ${call.function.name}`);
      continue;
    }
    let args: unknown;
    try {
      args = JSON.parse(call.function.arguments || "{}");
    } catch {
      errs.push(`${call.function.name}: arguments are not JSON`);
      continue;
    }
    errs.push(...validateSchema(args, tool.function.parameters).map((e) => `${call.function.name}: ${e}`));
  }
  const called = calls.length > 0;
  if (called && r.assembled.finish_reason !== "tool_calls") errs.push(`finish_reason ${r.assembled.finish_reason} with tool calls`);
  return { id: c.id, expectCall: c.expectCall, called, schemaErrors: errs, ok: r.ok };
}

export interface ToolSuiteResult {
  checks: Check[];
  candidate: CaseResult[];
  reference: CaseResult[] | null;
}

export const TOOL_POLICY = { minAgreement: 0.75, minTriggerOnExpected: 0.6, maxTriggerOnUnexpected: 0.34 };

export function judgeToolSuite(candidate: CaseResult[], reference: CaseResult[] | null): ToolSuiteResult {
  const checks: Check[] = [];
  const answered = candidate.filter((c) => c.ok);
  checks.push({ name: "tool cases answered", ok: answered.length === candidate.length, detail: `${answered.length}/${candidate.length}` });
  const schemaErrors = candidate.flatMap((c) => c.schemaErrors.map((e) => `${c.id}: ${e}`));
  checks.push({ name: "tool call schema accuracy", ok: schemaErrors.length === 0, detail: schemaErrors.length ? schemaErrors.slice(0, 5).join("; ") : "every call valid" });
  const exp = candidate.filter((c) => c.expectCall);
  const unexp = candidate.filter((c) => !c.expectCall);
  const trig = exp.filter((c) => c.called).length / Math.max(1, exp.length);
  const spurious = unexp.filter((c) => c.called).length / Math.max(1, unexp.length);
  checks.push({ name: "tools triggered when needed", ok: trig >= TOOL_POLICY.minTriggerOnExpected, detail: `${(trig * 100).toFixed(0)}%` });
  checks.push({ name: "no tool calls when not needed", ok: spurious <= TOOL_POLICY.maxTriggerOnUnexpected, detail: `${(spurious * 100).toFixed(0)}%` });
  if (reference) {
    const same = candidate.filter((c) => reference.find((r) => r.id === c.id)?.called === c.called).length / Math.max(1, candidate.length);
    checks.push({ name: "trigger agreement with reference", ok: same >= TOOL_POLICY.minAgreement, detail: `${(same * 100).toFixed(0)}%` });
  }
  return { checks, candidate, reference };
}
