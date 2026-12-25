"use client";

/**
 * The spending rules of an agent's key, to try before making one: set a cap, models, a maximum price and a backup, and
 * see what a request for each listed model would get at the prices live now, then take the rules as JSON, as an API
 * call, or into the app. It asks for no key and sends nothing.
 */
import { useState } from "react";
import { useCatalogue } from "@/components/developers/model-choice";
import { RulesEditor } from "@/components/developers/RulesEditor";
import button from "@/components/ui/Button.module.css";
import { CodeWindow } from "@/components/ui/code/CodeWindow";
import type { ApiModel, KeyRules } from "@/lib/cusp/api-types";
import { perM } from "@/lib/cusp/format";
import { NO_RULES, outcome, readDraft, rulesHref, type Outcome, type RulesDraft } from "@/lib/cusp/key-rules";
import { liveModels, pickLiveModel, spareModels } from "@/lib/cusp/live-model";
import { rulesSamples } from "./rules-output";
import styles from "./RulesBuilder.module.css";

/** A usual request, for "how many does the cap cover". */
const TOKENS = { in: 1000, out: 500 };

/** Where the builder starts: the fastest live model, with the next one behind it. */
function startFrom(models: ApiModel[] | null): RulesDraft {
  const first = pickLiveModel(models);
  const backup = spareModels(models).length > 1 ? pickLiveModel(models, { except: first }) : "";
  return { ...NO_RULES, daily: "0.50", total: "5", allowed: [first], backup };
}

function words(o: Outcome, nameOf: (id: string) => string): { tone: "yes" | "other" | "no"; text: string; code?: string } {
  if (o.kind === "answers") return { tone: "yes", text: "Answers" };
  if (o.kind === "falls_back") {
    const who = o.to ? `${nameOf(o.to)} answers` : "the closest allowed model answers";
    return { tone: "other", text: o.why === "price" ? `Over the price: ${who}` : `Offline: ${who}` };
  }
  const text = { model_not_allowed: "Refused: not an allowed model", price_above_key_limit: "Refused: over the maximum price", no_provider_available: "Refused: nobody serves it now" }[o.code];
  return { tone: "no", text, code: o.code };
}

/** How many usual requests the cap covers, on the first allowed model that answers, else the first that answers. */
function covers(r: KeyRules, models: ApiModel[]): string | null {
  const answering = liveModels(models).filter((x) => outcome(r, x.id, models).kind === "answers");
  const m = answering.find((x) => r.allowed_models?.includes(x.id)) ?? answering[0];
  const cap = r.daily_cap_micro ?? r.total_cap_micro;
  if (!m || !cap || !m.cusp.pricing.prompt || !m.cusp.pricing.completion) return null;
  // USDC per 1M tokens is micro-USDC per token.
  const each = Number(m.cusp.pricing.prompt) * TOKENS.in + Number(m.cusp.pricing.completion) * TOKENS.out;
  const n = Math.floor(Number(cap) / each);
  return `${n.toLocaleString("en-US")} requests ${r.daily_cap_micro ? "a day" : "in total"} to ${m.name}, at ${TOKENS.in.toLocaleString("en-US")} tokens in and ${TOKENS.out} out`;
}

export function RulesBuilder() {
  const models = useCatalogue();
  const [edited, setEdited] = useState<RulesDraft | null>(null);
  const draft = edited ?? startFrom(models);
  const { rules, errors } = readDraft(draft);
  const bad = Object.keys(errors).length > 0;
  const listed = (models ?? []).filter((m) => !m.cusp.auto);
  const nameOf = (id: string) => listed.find((m) => m.id === id)?.name ?? id;
  const reach = covers(rules, listed);

  return (
    <div className={styles.builder}>
      <div className={styles.edit}>
        <RulesEditor draft={draft} errors={errors} models={models} onChange={setEdited} />
      </div>
      <div className={styles.result}>
        <div className={styles.sheet} aria-live="polite">
          <p className={styles.sheetTitle}>What a request gets, at the prices live now</p>
          {listed.length ? (
            <ul className={styles.rows}>
              {listed.map((m) => {
                const w = words(outcome(rules, m.id, listed), nameOf);
                return (
                  <li key={m.id}>
                    <span className={styles.name}>
                      {m.name}
                      <span>{m.cusp.pricing.prompt ? `${perM(m.cusp.pricing.prompt)} in, ${perM(m.cusp.pricing.completion)} out` : "offline now"}</span>
                    </span>
                    <span className={styles.outcome} data-tone={w.tone}>
                      {w.text}
                      {w.code ? <code>{w.code}</code> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className={styles.wait}>Reading the live models.</p>
          )}
          <p className={styles.reach}>{bad ? "Fix the marked amount to see the result." : reach ? `The cap covers about ${reach}.` : "No cap: the key spends up to your account's own limit."}</p>
        </div>
        <CodeWindow fit samples={rulesSamples(rules)} title="Take the rules with you" lineNumbers={false} />
        <div className={styles.actions}>
          {/* A plain anchor: the app has its own root layout, and Next's Link drops the fragment on the way there. */}
          <a className={`${button.button} ${button.primary}`} href={rulesHref(rules)}>
            <span className={button.label}>Create a key with these rules</span>
          </a>
          {edited ? (
            <button type="button" className={styles.reset} onClick={() => setEdited(null)}>
              Start over
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
