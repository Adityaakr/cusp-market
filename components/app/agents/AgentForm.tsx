"use client";

/**
 * The form that makes an agent, and the one that edits its rules: the same fields in the same groups. Name, budget,
 * models and pace are in view; the rarely used rules fold under "Advanced rules", which opens by itself when one of
 * them is set or wrong. Making an agent shows what the rules mean in one sentence beside the form as they are typed;
 * once it is made, its key takes the form's place, and Done brings back an empty form.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { NO_AGENT_RULES, agentDraftOf, readAgentDraft, rulesSentence, TIERS, type AgentDraft } from "@/lib/cusp/agent-rules";
import type { ApiKeyRow, ApiModel, ApiNewKey } from "@/lib/cusp/api-types";
import { perM } from "@/lib/cusp/format";
import { draftOf, NO_RULES, readDraft, setRules, type RulesDraft } from "@/lib/cusp/key-rules";
import { KeyReveal } from "../account/KeyReveal";
import { useAction, useApi } from "../api";
import { ActionButton, Field, Input, MiniButton, Panel, Select } from "../ui";
import { Onchain } from "./Onchain";
import styles from "./AgentForm.module.css";

const nameIn = (models: ApiModel[] | null) => (id: string) => models?.find((m) => m.id === id)?.name ?? id;

/**
 * Both halves of an agent's rules as one draft, read into what the gateway takes. A field shows what is wrong with it
 * once the person has left it, or has tried to submit; `submit` then goes to the first field to fix.
 */
function useRules(first: () => { key: RulesDraft; agent: AgentDraft }) {
  const [draft, setDraft] = useState(first);
  const [left, setLeft] = useState<Record<string, boolean>>({});
  const [tried, setTried] = useState(false);
  const a = readDraft(draft.key);
  const b = readAgentDraft(draft.agent);
  const errors = { ...a.errors, ...b.errors };
  const bad = Object.keys(errors).length > 0;
  return {
    draft,
    rules: { ...a.rules, ...b.rules },
    keyRules: a.rules,
    agentRules: b.rules,
    bad,
    tried,
    leave: (field: string) => setLeft((l) => ({ ...l, [field]: true })),
    shown: (field: keyof typeof errors) => (tried || left[field] ? errors[field] : undefined),
    setKey: (patch: Partial<RulesDraft>) => setDraft((d) => ({ ...d, key: { ...d.key, ...patch } })),
    setAgent: (patch: Partial<AgentDraft>) => setDraft((d) => ({ ...d, agent: { ...d.agent, ...patch } })),
    /** True when the form may be sent; otherwise every mistake shows and the first one gets the cursor. */
    submit(form: HTMLFormElement, alsoBad = false) {
      if (!bad && !alsoBad) return true;
      flushSync(() => setTried(true));
      form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return false;
    },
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
  const text = (field: Parameters<Rules["shown"]>[0], label: string, value: string, onChange: (v: string) => void, more: { suffix?: string; placeholder?: string; type?: string; inputMode?: "decimal" | "numeric" } = {}) => {
    const error = r.shown(field);
    return (
      <Field label={label} htmlFor={`${id}-${field}`} hint={error ? <span className={styles.error}>{error}</span> : undefined}>
        <Input id={`${id}-${field}`} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} onBlur={() => r.leave(field)} aria-invalid={!!error} {...more} />
      </Field>
    );
  };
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
  const wrong = (["maxIn", "maxOut", "expires", "providers"] as const).some((f) => r.shown(f));
  const [open, setOpen] = useState(advanced > 0);

  return (
    <div className={styles.fields}>
      <Group title={name ? "Basics" : "Pace"}>
        <div className={styles.four}>
          {name ? <div className={styles.name}>{name}</div> : null}
          {text("ratePerMin", "Requests a minute", a.ratePerMin, (ratePerMin) => r.setAgent({ ratePerMin }), { placeholder: "no limit", inputMode: "numeric" })}
        </div>
      </Group>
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

/** The card that makes an agent: the form, then the new agent's key in its place. */
export function CreateAgent({ models, agents, sample, onCreated, onDone }: { models: ApiModel[] | null; agents?: ApiKeyRow[]; sample: boolean; onCreated: () => void; onDone: (prefix: string) => void }) {
  const [made, setMade] = useState<Made | null>(null);
  if (made)
    return (
      <Panel title="Agent created" subtitle={made.register ? "Copy its API key, then register it on Solana." : "Copy its key before you go on."}>
        <Created
          made={made}
          row={agents?.find((k) => k.prefix === made.key.prefix)}
          onChanged={onCreated}
          onDone={() => {
            setMade(null);
            onDone(made.key.prefix);
          }}
        />
      </Panel>
    );
  return (
    <Panel title="Create an agent" subtitle="Name it and set its budget. Every rule is optional.">
      <CreateForm
        models={models}
        sample={sample}
        onCreated={(m) => {
          setMade(m);
          onCreated();
        }}
      />
    </Panel>
  );
}

interface Made {
  key: ApiNewKey;
  rules: string;
  /** The owner asked to register it on chain. */
  register: boolean;
}

function Created({ made, row, onDone, onChanged }: { made: Made; row?: ApiKeyRow; onDone: () => void; onChanged: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // The form this replaces was taller: bring the key into view and tell a screen reader about it.
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    box.current?.closest("section")?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div className={styles.created} ref={box} tabIndex={-1}>
      <KeyReveal created={made.key} />
      <p className={styles.summaryText}>{made.rules}</p>
      {made.register ? <Onchain agent={row ?? made.key} setup onChanged={onChanged} /> : null}
      <div>
        <ActionButton variant={made.register ? "secondary" : "primary"} onClick={onDone}>Done</ActionButton>
      </div>
    </div>
  );
}

function CreateForm({ models, sample, onCreated }: { models: ApiModel[] | null; sample: boolean; onCreated: (m: Made) => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const [name, setName] = useState("");
  const [leftName, setLeftName] = useState(false);
  const [register, setRegister] = useState(false);
  const r = useRules(() => ({ key: NO_RULES, agent: NO_AGENT_RULES }));
  const named = name.trim();
  const noName = !named && (r.tried || leftName);
  const sentence = rulesSentence(r.rules, nameIn(models));

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!r.submit(e.currentTarget, !named)) return;
    const onlySet = Object.fromEntries(Object.entries(r.agentRules).filter(([, v]) => v !== null));
    const k = await run("create", () => api.createAgent(session!.token, named, { ...setRules(r.keyRules), ...onlySet }), `${named} created`);
    if (k) onCreated({ key: k, rules: sentence, register });
  }

  return (
    <form className={styles.box} onSubmit={create}>
      <div className={styles.create}>
        <Fields
          r={r}
          models={models}
          name={
            <Field label="Name" htmlFor="agent-name" hint={noName ? <span className={styles.error}>Give the agent a name</span> : undefined}>
              <Input
                id="agent-name"
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
                // Leaving it empty on the way to another field is not a mistake until something was typed.
                onBlur={() => setLeftName(leftName || name !== "")}
                placeholder="What it does, such as research"
                maxLength={64}
                disabled={sample}
                aria-required
                aria-invalid={noName}
              />
            </Field>
          }
        />
        <aside className={styles.summary} aria-label="Summary">
          <div className={styles.summaryBody}>
            <p className={styles.summaryLabel}>Summary</p>
            <p className={styles.summaryName} data-empty={!named || undefined}>
              {named || "No name yet"}
            </p>
            <p className={styles.summaryText} aria-live="polite">
              {r.bad ? "One of the rules is not valid yet." : sentence}
            </p>
            {/* Last steps, in order, each its own block: anything done with creating the agent goes above the button. */}
            <div className={styles.finish}>
              <label className={styles.model}>
                <input type="checkbox" checked={register} onChange={(e) => setRegister(e.target.checked)} disabled={sample} />
                <span>
                  Register on chain
                  <small>Next, your wallet signs its entry in the Solana Agent Registry. Its name, rules and spend become public.</small>
                </span>
              </label>
              <ActionButton type="submit" full busy={pending === "create"} disabled={sample}>
                Create agent
              </ActionButton>
              <p className={styles.hint}>{sample ? "Sample data: connect a gateway in Settings to create real agents." : "You can change, pause or revoke it at any time."}</p>
            </div>
          </div>
        </aside>
      </div>
    </form>
  );
}

export function EditAgent({ row, models, className, onClose, onCancel, onSaved }: { row: ApiKeyRow; models: ApiModel[] | null; className?: string; /** After saving. */ onClose: () => void; onCancel: () => void; onSaved: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const r = useRules(() => ({ key: draftOf(row), agent: agentDraftOf(row) }));

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!r.submit(e.currentTarget)) return;
    if (await run("save", () => api.updateAgent(session!.token, row.prefix, r.rules), row.onchain ? "Rules saved. Sign them on chain so the agent can go on." : "Rules saved. They apply within 30 seconds.")) {
      onSaved();
      onClose();
    }
  }

  return (
    <form className={className} onSubmit={save} aria-label={`Rules of ${row.name}`}>
      <div className={`${styles.box} ${styles.edit}`}>
        <Fields r={r} models={models} />
        <p className={styles.summaryText} aria-live="polite">
          {r.bad ? "One of the rules is not valid yet." : rulesSentence(r.rules, nameIn(models))}
        </p>
        <div className={styles.editActions}>
          <MiniButton type="submit" solid busy={pending === "save"}>
            Save rules
          </MiniButton>
          <MiniButton onClick={onCancel}>Cancel</MiniButton>
        </div>
      </div>
    </form>
  );
}
