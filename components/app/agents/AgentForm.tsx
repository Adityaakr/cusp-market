"use client";

/**
 * The form that makes an agent, and the one that edits its rules: the same fields in the same groups. Name, budget,
 * models and pace are in view; the rarely used rules fold under "Advanced rules", which opens by itself when one of
 * them is set or wrong. Making an agent shows what the rules mean in one sentence beside the form as they are typed.
 */
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { NO_AGENT_RULES, agentDraftOf, readAgentDraft, rulesSentence, TIERS, type AgentDraft } from "@/lib/cusp/agent-rules";
import type { ApiKeyRow, ApiModel, ApiNewKey } from "@/lib/cusp/api-types";
import { perM } from "@/lib/cusp/format";
import { draftOf, NO_RULES, readDraft, setRules, type RulesDraft } from "@/lib/cusp/key-rules";
import { useAction, useApi } from "../api";
import { ActionButton, Field, Input, MiniButton, Select } from "../ui";
import styles from "./AgentForm.module.css";

const nameIn = (models: ApiModel[] | null) => (id: string) => models?.find((m) => m.id === id)?.name ?? id;

/** Both halves of an agent's rules as one draft, read into what the gateway takes. */
function useRules(first: () => { key: RulesDraft; agent: AgentDraft }) {
  const [draft, setDraft] = useState(first);
  const a = readDraft(draft.key);
  const b = readAgentDraft(draft.agent);
  return {
    draft,
    rules: { ...a.rules, ...b.rules },
    keyRules: a.rules,
    agentRules: b.rules,
    errors: { ...a.errors, ...b.errors },
    bad: Object.keys(a.errors).length + Object.keys(b.errors).length > 0,
    setKey: (patch: Partial<RulesDraft>) => setDraft((d) => ({ ...d, key: { ...d.key, ...patch } })),
    setAgent: (patch: Partial<AgentDraft>) => setDraft((d) => ({ ...d, agent: { ...d.agent, ...patch } })),
    reset: () => setDraft({ key: NO_RULES, agent: NO_AGENT_RULES }),
  };
}
type Rules = ReturnType<typeof useRules>;

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className={styles.group}>
      <legend>{title}</legend>
      {children}
      {hint ? <p className={styles.hint}>{hint}</p> : null}
    </fieldset>
  );
}

function Fields({ r, models, name }: { r: Rules; models: ApiModel[] | null; name?: ReactNode }) {
  const id = useId();
  const { key: k, agent: a } = r.draft;
  const text = (field: keyof Rules["errors"], label: string, value: string, onChange: (v: string) => void, more: { suffix?: string; placeholder?: string; type?: string; inputMode?: "decimal" | "numeric" } = {}) => (
    <Field label={label} htmlFor={`${id}-${field}`} hint={r.errors[field] ? <span className={styles.error}>{r.errors[field]}</span> : undefined}>
      <Input id={`${id}-${field}`} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!r.errors[field]} {...more} />
    </Field>
  );
  const usdc = (placeholder: string) => ({ suffix: "USDC", placeholder, inputMode: "decimal" as const });

  const listed = (models ?? []).filter((m) => !m.cusp.auto);
  // A rule may name a model this catalogue no longer lists: keep it visible, so it can be taken out.
  const ids = [...new Set([...listed.map((m) => m.id), ...k.allowed, ...(k.backup ? [k.backup] : [])])];
  const byId = new Map(listed.map((m) => [m.id, m]));
  const priceOf = (m: string) => {
    const p = byId.get(m)?.cusp.pricing;
    return p?.prompt && p.completion ? `${perM(p.prompt)} in, ${perM(p.completion)} out` : "offline now";
  };
  const toggle = (m: string) => r.setKey({ allowed: k.allowed.includes(m) ? k.allowed.filter((x) => x !== m) : [...k.allowed, m] });

  const advanced = [k.maxIn, k.maxOut, k.backup, a.minTier, a.expires, a.providers].filter((v) => v.trim()).length;
  const wrong = (["maxIn", "maxOut", "expires", "providers"] as const).some((f) => r.errors[f]);
  const [open, setOpen] = useState(advanced > 0);

  return (
    <div className={styles.fields}>
      {name ? <Group title="Basics">{name}</Group> : null}
      <Group title="Budget" hint="Requests stop at a cap. The day resets at 00:00 UTC. A request that may cost more than the last amount waits for your approval.">
        <div className={styles.four}>
          {text("daily", "Per day", k.daily, (daily) => r.setKey({ daily }), usdc("no cap"))}
          {text("total", "In total", k.total, (total) => r.setKey({ total }), usdc("no cap"))}
          {text("perRequest", "Per request", a.perRequest, (perRequest) => r.setAgent({ perRequest }), usdc("no cap"))}
          {text("approvalAbove", "Ask me above", a.approvalAbove, (approvalAbove) => r.setAgent({ approvalAbove }), usdc("never"))}
        </div>
      </Group>
      <Group title="Models" hint="Pick none to allow every model. Prices are USDC per 1M tokens, fees included.">
        <div className={styles.models}>
          {ids.map((m) => (
            <label key={m} className={styles.model}>
              <input type="checkbox" checked={k.allowed.includes(m)} onChange={() => toggle(m)} />
              <span>
                {byId.get(m)?.name ?? m}
                <small>{priceOf(m)}</small>
              </span>
            </label>
          ))}
          {ids.length ? null : <p className={styles.hint}>The model list has not loaded.</p>}
        </div>
      </Group>
      <Group title="Limits">{text("ratePerMin", "Requests a minute", a.ratePerMin, (ratePerMin) => r.setAgent({ ratePerMin }), { placeholder: "no limit, or 1 to 600", inputMode: "numeric" })}</Group>
      <details className={styles.advanced} open={open || wrong} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          Advanced rules
          <span>{advanced ? `${advanced} set` : "price, backup, tier, providers, last day"}</span>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </summary>
        <div className={styles.three}>
          {text("maxIn", "Highest price, input", k.maxIn, (maxIn) => r.setKey({ maxIn }), { ...usdc("any"), suffix: "per 1M" })}
          {text("maxOut", "Highest price, output", k.maxOut, (maxOut) => r.setKey({ maxOut }), { ...usdc("any"), suffix: "per 1M" })}
          <Field label="Backup model" htmlFor={`${id}-backup`}>
            <Select id={`${id}-backup`} value={k.backup} onChange={(e) => r.setKey({ backup: e.target.value })}>
              <option value="">Closest live model</option>
              {ids
                .filter((m) => m === k.backup || !byId.get(m)?.cusp.community)
                .map((m) => (
                  <option key={m} value={m}>
                    {byId.get(m)?.name ?? m}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Lowest tier" htmlFor={`${id}-tier`}>
            <Select id={`${id}-tier`} value={a.minTier} onChange={(e) => r.setAgent({ minTier: e.target.value })}>
              <option value="">Any tier</option>
              {TIERS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
          </Field>
          {text("expires", "Last day", a.expires, (expires) => r.setAgent({ expires }), { type: "date" })}
          {text("providers", "Providers", a.providers, (providers) => r.setAgent({ providers }), { placeholder: "any; names, by comma" })}
        </div>
      </details>
    </div>
  );
}

export function CreateAgent({ models, sample, onCreated }: { models: ApiModel[] | null; sample: boolean; onCreated: (k: ApiNewKey) => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const [name, setName] = useState("");
  const r = useRules(() => ({ key: NO_RULES, agent: NO_AGENT_RULES }));

  async function create(e: FormEvent) {
    e.preventDefault();
    if (r.bad) return;
    const onlySet = Object.fromEntries(Object.entries(r.agentRules).filter(([, v]) => v !== null));
    const k = await run("create", () => api.createAgent(session!.token, name.trim() || "agent", { ...setRules(r.keyRules), ...onlySet }), "Agent created. Copy its key now: it is not shown again.");
    if (k) {
      onCreated(k);
      setName("");
      r.reset();
    }
  }

  return (
    <form className={styles.box} onSubmit={create}>
      <div className={styles.create}>
        <Fields
          r={r}
          models={models}
          name={
            <Field label="Name" htmlFor="agent-name">
              <Input id="agent-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="research-agent" maxLength={64} disabled={sample} />
            </Field>
          }
        />
        <aside className={styles.summary} aria-label="Summary">
          <p className={styles.summaryLabel}>Summary</p>
          <p className={styles.summaryName}>{name.trim() || "agent"}</p>
          <p className={styles.summaryText} aria-live="polite">
            {r.bad ? "Fix the marked fields to see the rules." : rulesSentence(r.rules, nameIn(models))}
          </p>
          <ActionButton type="submit" full busy={pending === "create"} disabled={sample || r.bad}>
            Create agent
          </ActionButton>
          <p className={styles.hint}>{sample ? "Sample data: connect a gateway in Settings to create real agents." : "You can change, pause or revoke it at any time."}</p>
        </aside>
      </div>
    </form>
  );
}

export function EditAgent({ row, models, className, onClose, onSaved }: { row: ApiKeyRow; models: ApiModel[] | null; className?: string; onClose: () => void; onSaved: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const r = useRules(() => ({ key: draftOf(row), agent: agentDraftOf(row) }));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (r.bad) return;
    if (await run("save", () => api.updateAgent(session!.token, row.prefix, r.rules), "Rules saved. They apply within 30 seconds.")) {
      onSaved();
      onClose();
    }
  }

  return (
    <form className={className} onSubmit={save} aria-label={`Rules of ${row.name}`}>
      <div className={`${styles.box} ${styles.edit}`}>
        <Fields r={r} models={models} />
        <p className={styles.summaryText} aria-live="polite">
          {r.bad ? "Fix the marked fields to save." : rulesSentence(r.rules, nameIn(models))}
        </p>
        <div className={styles.editActions}>
          <MiniButton type="submit" solid busy={pending === "save"} disabled={r.bad}>
            Save rules
          </MiniButton>
          <MiniButton onClick={onClose}>Cancel</MiniButton>
        </div>
      </div>
    </form>
  );
}
