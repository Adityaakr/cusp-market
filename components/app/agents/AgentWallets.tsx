"use client";

/**
 * Agent wallets on /app/agents (docs/agent-wallets.md): the owner's agents with their rules, live spend and refusals;
 * approvals waiting for the owner; pause, resume, stop every agent, revoke; create an agent with its policy; and one
 * agent's spend log. The gateway enforces every rule before it routes or holds anything; this page only sets and shows.
 */
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { RulesEditor } from "@/components/developers/RulesEditor";
import { agentDraftOf, agentState, NO_AGENT_RULES, readAgentDraft, refusalWords, ruleChips, TIERS, type AgentDraft, type AgentErrors, type AgentState } from "@/lib/cusp/agent-rules";
import type { ApiAgentActivity, ApiApproval, ApiKeyRow, ApiModel, ApiNewKey } from "@/lib/cusp/api-types";
import { credits, dateTime, microUsdc, relTime } from "@/lib/cusp/format";
import { draftOf, NO_RULES, readDraft, setRules, type RulesDraft } from "@/lib/cusp/key-rules";
import { KeyReveal } from "../account/KeyReveal";
import { useAction, useApi, useNow, useQuery } from "../api";
import { ActionButton, Empty, ErrorNote, Field, Input, Meter, MiniButton, Panel, Select, Skeleton, StatusTag, ui } from "../ui";
import account from "../account/Account.module.css";
import pages from "../pages.module.css";
import styles from "./AgentWallets.module.css";

const nameIn = (models: ApiModel[] | null) => (id: string) => models?.find((m) => m.id === id)?.name ?? id;

/** The state in a word, with a tone from the shared status colours. */
const STATE_TAG: Record<AgentState, { status: string; label: string }> = {
  running: { status: "active", label: "running" },
  paused: { status: "probation", label: "paused" },
  expired: { status: "unregistered", label: "expired" },
  stopped: { status: "suspended", label: "stopped" },
  revoked: { status: "unregistered", label: "revoked" },
};

export function AgentWallets({ models }: { models: ApiModel[] | null }) {
  const { session } = useApi();
  const token = session?.token ?? null;
  const agents = useQuery((a) => a.agents(token), [token], { refreshMs: 15_000 });
  const approvals = useQuery((a) => a.approvals(token), [token], { refreshMs: 10_000 });
  const [created, setCreated] = useState<ApiNewKey | null>(null);
  const reload = () => {
    agents.reload();
    approvals.reload();
  };
  const sample = agents.source === "sample";

  return (
    <>
      <section className={pages.section}>
        <Panel
          title="Your agents"
          subtitle="Each agent is a key with its own budget and rules. CUSP checks them on every request, before anything is routed or held."
          actions={agents.data ? <StopAll stoppedAt={agents.data.stoppedAt} disabled={sample} onDone={reload} /> : null}
          flush
        >
          {approvals.data?.length ? <Approvals rows={approvals.data} onDone={reload} /> : null}
          {agents.error ? (
            <div style={{ padding: 16 }}>
              <ErrorNote error={agents.error} onRetry={agents.reload} />
            </div>
          ) : !agents.data ? (
            <div style={{ padding: 16, display: "grid", gap: 10 }}>
              <Skeleton h={18} />
              <Skeleton h={18} />
            </div>
          ) : (
            <AgentList keys={agents.data.keys} stoppedAt={agents.data.stoppedAt} models={models} sample={sample} onChanged={reload} />
          )}
        </Panel>
      </section>

      <section className={pages.section}>
        <Panel title="Create an agent" subtitle="Name it and set its budget. Every rule is optional; you can change them, pause the agent or revoke it at any time.">
          <CreateAgent models={models} sample={sample} onCreated={(k) => (setCreated(k), reload())} />
          {created ? <KeyReveal key={created.prefix} created={created} onDone={() => setCreated(null)} /> : null}
        </Panel>
      </section>
    </>
  );
}

function StopAll({ stoppedAt, disabled, onDone }: { stoppedAt: number | null; disabled: boolean; onDone: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  async function toggle() {
    const stop = !stoppedAt;
    if (stop && !window.confirm("Stop every agent of this account? Their requests are refused at once, until you resume them.")) return;
    if (await run("stop", () => api.setAgentsStopped(session!.token, stop), stop ? "Every agent stopped" : "Agents resumed")) onDone();
  }
  return (
    <MiniButton busy={pending === "stop"} disabled={disabled} solid={!!stoppedAt} onClick={() => void toggle()}>
      {stoppedAt ? "Resume all agents" : "Stop all agents"}
    </MiniButton>
  );
}

function Approvals({ rows, onDone }: { rows: ApiApproval[]; onDone: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const now = useNow(30_000);
  async function decide(a: ApiApproval, approve: boolean) {
    if (await run(a.id, () => api.decideApproval(session!.token, a.id, approve), approve ? "Approved: the agent can send that request once" : "Denied")) onDone();
  }
  return (
    <div className={styles.asks}>
      <p className={styles.openTitle}>Waiting for your approval</p>
      {rows.map((a) => (
        <div className={styles.ask} key={a.id}>
          <div className={styles.askText}>
            <span>
              <b>{a.key_name ?? a.key_prefix ?? "agent"}</b> asks to spend up to {microUsdc(a.needed_micro)} on <span className={ui.mono}>{a.model}</span>
            </span>
            <span className={styles.left}>
              Asked {relTime(Math.min(a.created_at, now - 1), now)}, open until {dateTime(a.expires_at)}
            </span>
          </div>
          <div className={styles.actions}>
            <MiniButton solid busy={pending === a.id} onClick={() => void decide(a, true)}>
              Approve
            </MiniButton>
            <MiniButton disabled={pending === a.id} onClick={() => void decide(a, false)}>
              Deny
            </MiniButton>
          </div>
        </div>
      ))}
    </div>
  );
}

type AgentPane = { prefix: string; show: "log" | "rules" } | null;

function AgentList({ keys, stoppedAt, models, sample, onChanged }: { keys: ApiKeyRow[]; stoppedAt: number | null; models: ApiModel[] | null; sample: boolean; onChanged: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const now = useNow(30_000);
  const [pane, setPane] = useState<AgentPane>(null);
  const active = keys.filter((k) => !k.revoked_at);

  async function pause(k: ApiKeyRow, paused: boolean) {
    if (await run(`p:${k.prefix}`, () => api.updateAgent(session!.token, k.prefix, { paused }), paused ? `${k.name} paused: its requests are refused from now` : `${k.name} resumed`)) onChanged();
  }
  async function revoke(k: ApiKeyRow) {
    if (!window.confirm(`Revoke ${k.name} (${k.prefix}…)? Its key stops working at once and cannot be used again.`)) return;
    if (await run(`r:${k.prefix}`, () => api.revokeKey(session!.token, k.prefix), `${k.name} revoked`)) {
      if (pane?.prefix === k.prefix) setPane(null);
      onChanged();
    }
  }

  if (!active.length)
    return (
      <div style={{ padding: 16 }}>
        <Empty title="No agents yet">Create one below, or connect an agent above: each gets its own key and budget.</Empty>
      </div>
    );
  return (
    <ul className={styles.list}>
      {active.map((k) => {
        const tag = STATE_TAG[agentState(k, stoppedAt, now)];
        const show = pane?.prefix === k.prefix ? pane.show : null;
        const toggle = (what: "log" | "rules") => setPane(show === what ? null : { prefix: k.prefix, show: what });
        return (
          <li key={k.prefix} className={styles.agent}>
            <div className={styles.head}>
              <div className={styles.who}>
                <div className={styles.nameRow}>
                  <h3 className={styles.name}>{k.name}</h3>
                  <StatusTag status={tag.status} label={tag.label} />
                </div>
                <span className={styles.key}>{k.prefix}…</span>
              </div>
              <div className={styles.actions} role="group" aria-label={`Actions for ${k.name}`}>
                <MiniButton onClick={() => toggle("log")}>{show === "log" ? "Hide log" : "Spend log"}</MiniButton>
                <MiniButton busy={pending === `p:${k.prefix}`} disabled={sample} onClick={() => void pause(k, !k.paused)}>
                  {k.paused ? "Resume" : "Pause"}
                </MiniButton>
                <MiniButton disabled={sample} onClick={() => toggle("rules")}>
                  Edit rules
                </MiniButton>
                <MiniButton danger busy={pending === `r:${k.prefix}`} disabled={sample} onClick={() => void revoke(k)}>
                  Revoke
                </MiniButton>
              </div>
            </div>
            <div className={styles.figures}>
              <Spend label="Spent today" spent={k.spent_today_micro} cap={k.daily_cap_micro} left={k.daily_left_micro} none="No daily cap" />
              <Spend label="Spent in total" spent={k.spent_total_micro} cap={k.total_cap_micro} left={k.total_left_micro} none="No total cap" />
              <div className={styles.figure}>
                <span className={styles.label}>Refused today</span>
                <span className={styles.value}>{k.refusals_today ?? 0}</span>
              </div>
              <div className={styles.figure}>
                <span className={styles.label}>Last used</span>
                <span className={styles.value}>{k.last_used_at ? relTime(Math.min(k.last_used_at, now - 1), now) : "No record"}</span>
              </div>
            </div>
            <Rules row={k} models={models} />
            {show === "rules" ? <EditAgent row={k} models={models} onClose={() => setPane(null)} onSaved={onChanged} /> : null}
            {show === "log" ? <SpendLog row={k} models={models} onClose={() => setPane(null)} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Spent against its cap, to the micro-USDC: agents spend in amounts that would round away. */
function Spend({ label, spent, cap, left, none }: { label: string; spent?: string; cap?: string | null; left?: string | null; none: string }) {
  const of = (micro: string) => credits(Number(micro) / 1e6, { unit: false });
  return (
    <div className={`${styles.figure} ${styles.spend}`}>
      <span className={styles.label}>{label}</span>
      {spent === undefined ? (
        <span className={styles.left}>No record</span>
      ) : (
        <>
          <span className={styles.value}>
            {of(spent)} <span>{cap ? `of ${of(cap)} USDC` : "USDC"}</span>
          </span>
          {cap ? <Meter label={`${label}, of its cap`} value={Number(spent)} max={Number(cap)} /> : null}
          <span className={styles.left}>{cap ? (left != null ? `${of(left)} USDC left` : "") : none}</span>
        </>
      )}
    </div>
  );
}

const CHIPS = 6;

function Rules({ row, models }: { row: ApiKeyRow; models: ApiModel[] | null }) {
  const [all, setAll] = useState(false);
  const chips = ruleChips(row, nameIn(models));
  if (!chips.length) return <p className={styles.left}>No rules: only your account&apos;s own limits apply.</p>;
  // One rule left over is shown rather than folded away.
  const more = chips.length > CHIPS + 1 ? chips.length - CHIPS : 0;
  const folds = more > 0 || chips.some((c) => c.names);
  return (
    <ul className={styles.rules} aria-label={`Rules of ${row.name}`}>
      {(all || !more ? chips : chips.slice(0, CHIPS)).map((c) => (
        <li key={c.label} className={styles.rule}>
          <span>{c.label}</span> {all && c.names ? c.names : c.value}
        </li>
      ))}
      {folds ? (
        <li>
          <button type="button" className={styles.more} aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show less" : more > 0 ? `+${more} more` : "Show names"}
          </button>
        </li>
      ) : null}
    </ul>
  );
}

/** The rules beyond caps, models and price: per request, approval, rate, expiry, tier, providers. */
function AgentRulesEditor({ draft, errors, onChange }: { draft: AgentDraft; errors: AgentErrors; onChange: (d: AgentDraft) => void }) {
  const set = (patch: Partial<AgentDraft>) => onChange({ ...draft, ...patch });
  const err = (k: keyof AgentDraft) => (errors[k] ? <span className={ui.muted}>{errors[k]}</span> : null);
  return (
    <div className={pages.form} style={{ marginTop: 12 }}>
      <div className={pages.row}>
        <Field label="Per request" htmlFor="ag-req" hint={err("perRequest") ?? "The most one request may cost. A larger max_tokens needs more."}>
          <Input id="ag-req" inputMode="decimal" suffix="USDC" placeholder="no cap" value={draft.perRequest} onChange={(e) => set({ perRequest: e.target.value })} aria-invalid={!!errors.perRequest} />
        </Field>
        <Field label="Ask me above" htmlFor="ag-appr" hint={err("approvalAbove") ?? "A request that may cost more waits for your approval here."}>
          <Input id="ag-appr" inputMode="decimal" suffix="USDC" placeholder="never ask" value={draft.approvalAbove} onChange={(e) => set({ approvalAbove: e.target.value })} aria-invalid={!!errors.approvalAbove} />
        </Field>
      </div>
      <div className={pages.row}>
        <Field label="Requests a minute" htmlFor="ag-rate" hint={err("ratePerMin") ?? "Up to 600."}>
          <Input id="ag-rate" inputMode="numeric" placeholder="no limit" value={draft.ratePerMin} onChange={(e) => set({ ratePerMin: e.target.value })} aria-invalid={!!errors.ratePerMin} />
        </Field>
        <Field label="Last day" htmlFor="ag-exp" hint={err("expires") ?? "The key stops at 00:00 UTC after this day."}>
          <Input id="ag-exp" type="date" value={draft.expires} onChange={(e) => set({ expires: e.target.value })} aria-invalid={!!errors.expires} />
        </Field>
      </div>
      <div className={pages.row}>
        <Field label="Lowest tier" htmlFor="ag-tier" hint="Only endpoints checked at this tier or above may answer.">
          <Select id="ag-tier" value={draft.minTier} onChange={(e) => set({ minTier: e.target.value })}>
            <option value="">Any tier</option>
            {TIERS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Providers" htmlFor="ag-prov" hint={err("providers") ?? "Names or ids, separated by commas. Empty allows every provider."}>
          <Input id="ag-prov" placeholder="every provider" value={draft.providers} onChange={(e) => set({ providers: e.target.value })} aria-invalid={!!errors.providers} />
        </Field>
      </div>
    </div>
  );
}

function CreateAgent({ models, sample, onCreated }: { models: ApiModel[] | null; sample: boolean; onCreated: (k: ApiNewKey) => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const [name, setName] = useState("");
  const [rules, setRulesDraft] = useState<RulesDraft>(NO_RULES);
  const [agent, setAgent] = useState<AgentDraft>(NO_AGENT_RULES);
  const a = readDraft(rules);
  const b = readAgentDraft(agent);
  const bad = Object.keys(a.errors).length + Object.keys(b.errors).length > 0;

  async function create(e: FormEvent) {
    e.preventDefault();
    if (bad) return;
    const onlySet = Object.fromEntries(Object.entries(b.rules).filter(([, v]) => v !== null));
    const k = await run("create", () => api.createAgent(session!.token, name.trim() || "agent", { ...setRules(a.rules), ...onlySet }), "Agent created. Copy its key now: it is not shown again.");
    if (k) {
      onCreated(k);
      setName("");
      setRulesDraft(NO_RULES);
      setAgent(NO_AGENT_RULES);
    }
  }

  return (
    <form className={pages.form} onSubmit={create}>
      <Field label="Name" htmlFor="agent-name" hint="Such as the agent or the job it does.">
        <Input id="agent-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="research-agent" maxLength={64} disabled={sample} />
      </Field>
      <div className={account.editBox}>
        <RulesEditor draft={rules} errors={a.errors} models={models} onChange={setRulesDraft} />
        <AgentRulesEditor draft={agent} errors={b.errors} onChange={setAgent} />
      </div>
      <div>
        <ActionButton type="submit" busy={pending === "create"} disabled={sample || bad}>
          Create agent
        </ActionButton>
      </div>
      {sample ? <p className={pages.fine}>Sample data: connect a gateway in Settings to create real agents.</p> : null}
    </form>
  );
}

function EditAgent({ row, models, onClose, onSaved }: { row: ApiKeyRow; models: ApiModel[] | null; onClose: () => void; onSaved: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const [rules, setRulesDraft] = useState(() => draftOf(row));
  const [agent, setAgent] = useState(() => agentDraftOf(row));
  const a = readDraft(rules);
  const b = readAgentDraft(agent);
  const bad = Object.keys(a.errors).length + Object.keys(b.errors).length > 0;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (await run("save", () => api.updateAgent(session!.token, row.prefix, { ...a.rules, ...b.rules }), "Rules saved. They apply within 30 seconds.")) {
      onSaved();
      onClose();
    }
  }

  return (
    <form className={styles.open} style={{ padding: 20 }} onSubmit={save} aria-label={`Rules of ${row.name}`}>
      <div className={account.editBox}>
        <p className={account.revealName}>
          Rules of {row.name} <span className={account.rulesHint}>{row.prefix}…</span>
        </p>
        <RulesEditor draft={rules} errors={a.errors} models={models} onChange={setRulesDraft} />
        <AgentRulesEditor draft={agent} errors={b.errors} onChange={setAgent} />
        <div className={account.editActions}>
          <MiniButton type="submit" solid busy={pending === "save"} disabled={bad}>
            Save rules
          </MiniButton>
          <MiniButton onClick={onClose}>Cancel</MiniButton>
        </div>
      </div>
    </form>
  );
}

function SpendLog({ row, models, onClose }: { row: ApiKeyRow; models: ApiModel[] | null; onClose: () => void }) {
  const { session } = useApi();
  const q = useQuery((a) => a.agentActivity(session?.token ?? null, row.prefix), [session?.token, row.prefix], { refreshMs: 15_000 });
  const now = useNow(30_000);
  const name = nameIn(models);
  return (
    <section className={styles.open} aria-label={`Spend log of ${row.name}`}>
      <div className={styles.openHead}>
        <div>
          <p className={styles.openTitle}>Spend log</p>
          <p className={styles.left}>Every request with what it cost and its receipt, and every request its rules refused. Newest first.</p>
        </div>
        <MiniButton onClick={onClose}>Close</MiniButton>
      </div>
      {q.error ? (
        <div style={{ padding: 16 }}>
          <ErrorNote error={q.error} onRetry={q.reload} />
        </div>
      ) : q.data === undefined ? (
        <div style={{ padding: 16 }}>
          <Skeleton h={60} />
        </div>
      ) : q.data === null ? (
        <div style={{ padding: 16 }}>
          <Empty title="No log in sample data">Connect a gateway in Settings to see what an agent spent.</Empty>
        </div>
      ) : (
        <LogTables data={q.data} now={now} name={name} />
      )}
    </section>
  );
}

function LogTables({ data, now, name }: { data: ApiAgentActivity; now: number; name: (id: string) => string }) {
  return (
    <div style={{ display: "grid", gap: 0 }}>
      <div className={ui.fit}>
        <table className={ui.table}>
          <thead>
            <tr>
              <th>Request</th>
              <th>Model</th>
              <th>Result</th>
              <th>Tokens</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {data.requests.length === 0 ? (
              <tr>
                <td colSpan={5} className={ui.muted}>
                  No requests yet.
                </td>
              </tr>
            ) : (
              data.requests.map((r) => (
                <tr key={r.id}>
                  <td data-label="Request">
                    <span className={ui.cellStack}>
                      {r.receipt_hash ? (
                        <Link className={ui.linkish} href={`/app/receipts/${r.id}`}>
                          Receipt
                        </Link>
                      ) : (
                        <span className={ui.muted}>No receipt</span>
                      )}
                      <span className={ui.cellSub}>{relTime(r.created_at, now)}</span>
                    </span>
                  </td>
                  <td data-label="Model">{name(r.model)}</td>
                  <td data-label="Result">
                    <StatusTag status={r.status === "ok" ? "ok" : "error"} label={r.status === "ok" ? "answered" : r.status} />
                  </td>
                  <td data-label="Tokens" className={ui.muted}>{r.prompt_tokens != null ? `${r.prompt_tokens} in, ${r.completion_tokens ?? 0} out` : "—"}</td>
                  <td data-label="Cost">{microUsdc(r.billed_micro)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <div className={ui.fit}>
        <table className={ui.table}>
          <thead>
            <tr>
              <th>Refused</th>
              <th>Rule</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            {data.refusals.length === 0 ? (
              <tr>
                <td colSpan={3} className={ui.muted}>
                  Nothing refused.
                </td>
              </tr>
            ) : (
              data.refusals.map((r) => (
                <tr key={r.id}>
                  <td data-label="Refused">
                    <span className={ui.cellStack}>
                      <span>{refusalWords(r.code)}</span>
                      <span className={ui.cellSub}>{relTime(r.created_at, now)}</span>
                    </span>
                  </td>
                  <td data-label="Rule" className={ui.mono}>{r.rule ?? r.code}</td>
                  <td data-label="Why" data-wide className={ui.muted}>
                    {r.message}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data.approvals.length ? (
        <div className={ui.fit}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>Approval</th>
                <th>Model</th>
                <th>Up to</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {data.approvals.map((a) => (
                <tr key={a.id}>
                  <td data-label="Approval" className={ui.muted}>{relTime(a.created_at, now)}</td>
                  <td data-label="Model">{name(a.model)}</td>
                  <td data-label="Up to">{microUsdc(a.needed_micro)}</td>
                  <td data-label="State">{a.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
