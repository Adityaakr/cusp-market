/**
 * Models that think before they answer (Qwen3, gpt-oss) count the thinking as output tokens. With a small
 * `max_tokens` the whole budget can go to thinking and the answer comes back empty, though the tokens were used.
 * These helpers let the app chat leave room for thinking, notice an answer cut off while thinking, and resume it.
 */
import type { ChatRequest } from "./api";

type Message = ChatRequest["messages"][number];

/** Below this many output tokens a thinking model often has nothing left for the answer. */
export const THINKING_ROOM = 1024;

/**
 * Qwen3's hybrid thinking has a switch in the conversation itself (`/no_think`), so it works on every engine a
 * provider runs. gpt-oss always thinks; there is no switch the gateway passes on.
 */
export function canTurnOffThinking(model: string | null | undefined): boolean {
  return !!model && /^qwen\/qwen3-/i.test(model);
}

/** The system message that turns Qwen3's thinking off for this request. */
export const NO_THINK: Message = { role: "system", content: "/no_think" };

export interface Finished {
  text: string;
  thinking: string;
  finishReason: string | null;
  completionTokens: number | null;
  maxTokens: number | null;
}

/** The answer ended at the output limit while the model was still thinking: no answer text, only reasoning. */
export function cutOffWhileThinking(a: Finished): boolean {
  if (a.text.trim() || !a.thinking.trim()) return false;
  if (a.finishReason === "length") return true;
  return a.completionTokens != null && a.maxTokens != null && a.completionTokens >= a.maxTokens;
}

/**
 * The messages that resume an answer cut off while thinking: the question, the reasoning so far as plain text (Qwen3's
 * template drops earlier thinking from the history, so it is not sent as thinking), and a request for the answer.
 * Where the model has a switch, thinking is turned off so the new budget goes to the answer.
 */
export function resumeMessages(history: Message[], prompt: string, thinking: string, model: string): Message[] {
  return [
    ...(canTurnOffThinking(model) ? [NO_THINK] : []),
    ...history,
    { role: "user", content: prompt },
    { role: "assistant", content: `My reasoning so far, cut off at the output limit:\n\n${thinking.trim()}` },
    { role: "user", content: "Continue from that reasoning and give the final answer now." },
  ];
}
