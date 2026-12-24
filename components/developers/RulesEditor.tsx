"use client";

/**
 * The spending rules of an API key: caps, allowed models, a price limit and a backup model. Used where a key is made
 * or edited in the app, and by the builder on /agents. It edits a draft; lib/cusp/key-rules.ts reads it.
 */
import { useId, type ReactNode } from "react";
import type { ApiModel } from "@/lib/cusp/api-types";
import { perM } from "@/lib/cusp/format";
import type { RulesDraft, RulesErrors } from "@/lib/cusp/key-rules";
import styles from "./RulesEditor.module.css";

function Money({ label, unit, value, error, placeholder, onChange }: { label: string; unit: string; value: string; error?: string; placeholder: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label className={styles.sub} htmlFor={id}>
        {label}
      </label>
      <span className={styles.money} data-bad={error ? true : undefined}>
        <input id={id} inputMode="decimal" autoComplete="off" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined} />
        <span aria-hidden="true">{unit}</span>
      </span>
      {error ? (
        <span id={`${id}-e`} className={styles.error}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

function Rule({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <fieldset className={styles.rule}>
      <legend className={styles.title}>{title}</legend>
      <p className={styles.hint}>{hint}</p>
      {children}
    </fieldset>
  );
}

export function RulesEditor({ draft, errors, models, onChange }: { draft: RulesDraft; errors: RulesErrors; models: ApiModel[] | null; onChange: (d: RulesDraft) => void }) {
  const set = (patch: Partial<RulesDraft>) => onChange({ ...draft, ...patch });
  const backupId = useId();
  const listed = (models ?? []).filter((m) => !m.cusp.auto);
  // A rule may name a model this catalogue no longer lists: keep it visible, so it can be taken out.
  const ids = [...new Set([...listed.map((m) => m.id), ...draft.allowed, ...(draft.backup ? [draft.backup] : [])])];
  const byId = new Map(listed.map((m) => [m.id, m]));
  const priceOf = (id: string) => {
    const p = byId.get(id)?.cusp.pricing;
    return p?.prompt && p.completion ? `${perM(p.prompt)} in, ${perM(p.completion)} out` : "offline now";
  };
  const toggle = (id: string) => set({ allowed: draft.allowed.includes(id) ? draft.allowed.filter((x) => x !== id) : [...draft.allowed, id] });
  return (
    <div className={styles.rules}>
      <Rule title="Spending cap" hint="Requests stop at the cap, counting the ones still running. The day resets at 00:00 UTC.">
        <div className={styles.pair}>
          <Money label="Per day" unit="USDC" value={draft.daily} placeholder="no cap" error={errors.daily} onChange={(daily) => set({ daily })} />
          <Money label="In total" unit="USDC" value={draft.total} placeholder="no cap" error={errors.total} onChange={(total) => set({ total })} />
        </div>
      </Rule>
      <Rule title="Allowed models" hint="Pick none to allow every model.">
        <div className={styles.models}>
          {ids.map((id) => (
            <label key={id} className={styles.model}>
              <input type="checkbox" checked={draft.allowed.includes(id)} onChange={() => toggle(id)} />
              <span className={styles.modelName}>{byId.get(id)?.name ?? id}</span>
              <span className={styles.modelPrice}>{priceOf(id)}</span>
            </label>
          ))}
          {ids.length === 0 ? <p className={styles.hint}>The model list has not loaded.</p> : null}
        </div>
      </Rule>
      <Rule title="Maximum price" hint="Per 1M tokens, fees included. A provider that costs more is never used.">
        <div className={styles.pair}>
          <Money label="Input" unit="USDC" value={draft.maxIn} placeholder="any price" error={errors.maxIn} onChange={(maxIn) => set({ maxIn })} />
          <Money label="Output" unit="USDC" value={draft.maxOut} placeholder="any price" error={errors.maxOut} onChange={(maxOut) => set({ maxOut })} />
        </div>
      </Rule>
      <Rule title="Backup model" hint="Answers when the model asked for is offline or over the maximum price.">
        <span className={styles.selectWrap}>
          <select id={backupId} aria-label="Backup model" className={styles.select} value={draft.backup} onChange={(e) => set({ backup: e.target.value })}>
            <option value="">{draft.allowed.length ? "The closest allowed model" : "The closest live model"}</option>
            {ids.filter((id) => id === draft.backup || !byId.get(id)?.cusp.community).map((id) => (
              <option key={id} value={id}>{`${byId.get(id)?.name ?? id}: ${priceOf(id)}`}</option>
            ))}
          </select>
        </span>
      </Rule>
    </div>
  );
}
