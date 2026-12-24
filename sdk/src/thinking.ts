/**
 * Turning a model's thinking off (docs/spec.md section 9, "Thinking"). Qwen3 thinks before it answers unless the
 * conversation says `/no_think`; that switch is part of the model, so it works on every engine a provider runs. A
 * request asks for it with `reasoning: { effort: "none" }` (also `reasoning: { enabled: false }`, `reasoning_effort:
 * "none"` or `chat_template_kwargs: { enable_thinking: false }`), and the gateway appends the switch to the last user
 * message before it hashes and forwards the request. The rule is fixed so a buyer can rebuild the hashed request
 * (`hashedRequestFor`): the node signs the messages it was sent, switch included.
 */

/** The text appended to the last user message, after a blank line. */
export const NO_THINK = "/no_think";

/** Models with a thinking switch in the conversation: Qwen3's hybrid thinking. gpt-oss always thinks. */
export function hasThinkingSwitch(model: string): boolean {
  return /^qwen\/qwen3-/i.test(model);
}

export interface ThinkingFields {
  reasoning?: { effort?: unknown; enabled?: unknown } | null;
  reasoning_effort?: unknown;
  chat_template_kwargs?: { enable_thinking?: unknown } | null;
}

const OFF = new Set(["none", "minimal"]);

/** Whether a request asks the model not to think. */
export function wantsThinkingOff(r: ThinkingFields): boolean {
  const effort = r.reasoning?.effort ?? r.reasoning_effort;
  return (typeof effort === "string" && OFF.has(effort)) || r.reasoning?.enabled === false || r.chat_template_kwargs?.enable_thinking === false;
}

type Part = { type?: unknown; text?: unknown };

/**
 * The messages with the switch appended to the last user message: string content gets `\n\n/no_think`; array content
 * gets a text part. Unchanged when there is no user message or it already ends with the switch.
 */
export function withThinkingOff<T>(messages: T): T {
  if (!Array.isArray(messages)) return messages;
  let i = -1;
  for (let j = messages.length - 1; j >= 0; j--) {
    if ((messages[j] as { role?: unknown } | null)?.role === "user") {
      i = j;
      break;
    }
  }
  if (i < 0) return messages;
  const m = messages[i] as { content?: unknown };
  let content: unknown;
  if (typeof m.content === "string") {
    if (m.content.trimEnd().endsWith(NO_THINK)) return messages;
    content = `${m.content}\n\n${NO_THINK}`;
  } else if (Array.isArray(m.content)) {
    const last = m.content[m.content.length - 1] as Part | undefined;
    if (last?.type === "text" && typeof last.text === "string" && last.text.trimEnd().endsWith(NO_THINK)) return messages;
    content = [...m.content, { type: "text", text: NO_THINK }];
  } else return messages;
  const out = [...messages];
  out[i] = { ...m, content } as T extends (infer U)[] ? U : never;
  return out as T;
}

/** The messages a model is sent for this request: the switch applied when the request turns thinking off and the model has one. */
export function messagesFor<T>(request: ThinkingFields & { messages: T }, model: string): T {
  return wantsThinkingOff(request) && hasThinkingSwitch(model) ? withThinkingOff(request.messages) : request.messages;
}
