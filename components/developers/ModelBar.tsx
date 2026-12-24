"use client";

/**
 * The model picker on a code sample: the playground's picker over the models live now and Auto, then the pick's
 * measured speed and, for a model that thinks first, what the sample does about it. The pick is shared with every other
 * sample (model-choice.ts). There is no "run it" button: a key belongs in the reader's own shell, not in a page.
 */
import type { ApiModel } from "@/lib/cusp/api-types";
import { rememberModel, type ModelChoice } from "./model-choice";
import { ModelPicker } from "./ModelPicker";
import type { thinkingIn } from "./model-samples";
import styles from "./ModelBar.module.css";

const SLOW = "Thinks before it answers, so a short question can take a minute.";
const AUTO = "CUSP picks the best live model for each request. The answer names it, and you pay that model's price.";
const NOTE = { switch: "Thinks before it answers. This code turns that off.", always: "Always thinks before it answers. This code streams, or leaves room for it." } as const;

const speedText = (m: ApiModel): string | null => {
  const s = m.cusp.speed;
  if (!s || m.cusp.auto) return null;
  if (s.ttft_p50_ms == null) return `${Math.round(s.tps_p50)} tokens a second`;
  const first = s.ttft_p50_ms >= 1000 ? `${(s.ttft_p50_ms / 1000).toFixed(1)} s` : `${Math.round(s.ttft_p50_ms)} ms`;
  return `${first} to first token, ${Math.round(s.tps_p50)} tokens a second`;
};

function noteFor(thinking: ModelChoice["thinking"], code: ReturnType<typeof thinkingIn>): string | null {
  if (thinking === "auto") return AUTO;
  if (thinking === "never" || code === "none") return null;
  return code === "handled" ? NOTE[thinking] : SLOW;
}

export function ModelBar({ choice, code = "handled" }: { choice: ModelChoice; code?: ReturnType<typeof thinkingIn> }) {
  const speed = choice.model ? speedText(choice.model) : null;
  const note = noteFor(choice.thinking, code);
  return (
    <div className={styles.bar}>
      <span className={styles.label}>Model</span>
      <ModelPicker models={choice.options.length ? choice.options : null} value={choice.id} onChange={rememberModel} />
      {speed ? <span className={styles.meta}>{speed}</span> : null}
      {note ? <p className={styles.note}>{note}</p> : null}
    </div>
  );
}
