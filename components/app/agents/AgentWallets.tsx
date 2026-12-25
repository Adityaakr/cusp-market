"use client";

/**
 * Agent wallets on /app/agents (docs/agent-wallets.md): the owner's agents with their rules, live spend and refusals;
 * approvals waiting for the owner (ApprovalQueue); pause, resume, stop every agent, revoke; create an agent with its policy; and one
 * agent's spend log. The gateway enforces every rule before it routes or holds anything; this page only sets and shows.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ONCHAIN_TAG } from "@/lib/cusp/agent-onchain";
import { agentState, refusalWords, ruleChips, type AgentState } from "@/lib/cusp/agent-rules";
import type { ApiAgentActivity, ApiKeyRow, ApiModel } from "@/lib/cusp/api-types";
import { approvalWords, exactUsdc } from "@/lib/cusp/approvals";
import { credits, microUsdc, relTime } from "@/lib/cusp/format";
import { useAction, useApi, useNow, useQuery } from "../api";
import { Empty, ErrorNote, Meter, MiniButton, Panel, Skeleton, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";
import { CreateAgent, EditAgent } from "./AgentForm";
import { AllowanceForm, ApprovalQueue, RunningAllowance } from "./ApprovalQueue";
import { Onchain, OnchainLinks } from "./Onchain";
import styles from "./AgentWallets.module.css";

const nameIn = (models: ApiModel[] | null) => (id: string) => models?.find((m) => m.id === id)?.name ?? id;

/** The state in a word, with a tone from the shared status colours. */
const STATE_TAG: Record<AgentState, { status: string; label: string }> = {
  running: { status: "active", label: "running" },
  paused: { status: "probation", label: "paused" },
  expired: { status: "unregistered", label: "expired" },
  stopped: { status: "suspended", label: "stopped" },
  revoked: { status: "unregistered", label: "revoked" },
  held: { status: "probation", label: "on hold" },
};

export function AgentWallets({ models }: { models: ApiModel[] | null }) {
  const { session } = useApi();
  const token = session?.token ?? null;
  const agents = useQuery((a) => a.agents(token), [token], { refreshMs: 15_000 });
  const approvals = useQuery((a) => a.approvals(token), [token], { refreshMs: 10_000 });
  const [goTo, setGoTo] = useState<string | null>(null);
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
          <ApprovalQueue rows={approvals.data ?? []} keys={agents.data?.keys ?? []} models={models} onDone={reload} />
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
            <AgentList keys={agents.data.keys} stoppedAt={agents.data.stoppedAt} models={models} sample={sample} goTo={goTo} onArrived={() => setGoTo(null)} onChanged={reload} />
          )}
        </Panel>
      </section>

      <section className={pages.section}>
        <CreateAgent models={models} agents={agents.data?.keys} sample={sample} onCreated={reload} onDone={setGoTo} />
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

type AgentPane = { prefix: string; show: "log" | "rules" | "chain" | "allowance" } | null;

/** `goTo` brings one agent into view as soon as it is listed: where a person lands after making it. */
function AgentList({ keys, stoppedAt, models, sample, goTo, onArrived, onChanged }: { keys: ApiKeyRow[]; stoppedAt: number | null; models: ApiModel[] | null; sample: boolean; goTo: string | null; onArrived: () => void; onChanged: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const now = useNow(30_000);
  const [pane, setPane] = useState<AgentPane>(null);
  // An agent revoked here stays listed while Solana still says otherwise, or still holds its budget.
  const active = keys.filter((k) => !k.revoked_at || (k.onchain && (k.onchain.state !== "revoked" || k.onchain.channel?.status === "open")));
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const row = goTo && list.current?.querySelector<HTMLElement>(`[data-agent="${CSS.escape(goTo)}"]`);
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    onArrived();
  }, [goTo, keys, onArrived]);

  async function pause(k: ApiKeyRow, paused: boolean) {
    if (await run(`p:${k.prefix}`, () => api.updateAgent(session!.token, k.prefix, { paused }), paused ? `${k.name} paused: its requests are refused from now` : `${k.name} resumed`)) onChanged();
  }
  async function revoke(k: ApiKeyRow) {
    if (!window.confirm(`Revoke ${k.name} (${k.prefix}…)? Its key stops working at once and cannot be used again.`)) return;
    if (await run(`r:${k.prefix}`, () => api.revokeKey(session!.token, k.prefix), `${k.name} revoked`)) {
      setPane(k.onchain ? { prefix: k.prefix, show: "chain" } : pane?.prefix === k.prefix ? null : pane);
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
    <ul className={styles.list} ref={list}>
      {active.map((k) => {
        const tag = STATE_TAG[agentState(k, stoppedAt, now)];
        const show = pane?.prefix === k.prefix ? pane.show : null;
        const toggle = (what: "log" | "rules" | "chain" | "allowance") => setPane(show === what ? null : { prefix: k.prefix, show: what });
        return (
          <li key={k.prefix} className={styles.agent} data-agent={k.prefix} tabIndex={-1}>
            <div className={styles.head}>
              <div className={styles.who}>
                <div className={styles.nameRow}>
                  <h3 className={styles.name}>{k.name}</h3>
                  <StatusTag status={tag.status} label={tag.label} />
                  {k.onchain ? <StatusTag {...ONCHAIN_TAG[k.onchain.state]} /> : null}
                </div>
                <span className={styles.key}>{k.prefix}…</span>
              </div>
              <div className={styles.actions} role="group" aria-label={`Actions for ${k.name}`}>
                <MiniButton onClick={() => toggle("log")}>{show === "log" ? "Hide log" : "Spend log"}</MiniButton>
                <MiniButton disabled={sample} solid={k.onchain?.state === "policy_hash_mismatch" || (!!k.revoked_at && show !== "chain")} onClick={() => toggle("chain")}>
                  {show === "chain" ? "Hide on chain" : k.onchain?.state === "policy_hash_mismatch" && !k.revoked_at ? "Sign new rules" : "On chain"}
                </MiniButton>
                {k.revoked_at ? null : (
                  <>
                    <MiniButton busy={pending === `p:${k.prefix}`} disabled={sample} onClick={() => void pause(k, !k.paused)}>
                      {k.paused ? "Resume" : "Pause"}
                    </MiniButton>
                    <MiniButton disabled={sample} onClick={() => toggle("rules")}>
                      Edit rules
                    </MiniButton>
                    {k.approval_above_micro ? (
                      <MiniButton disabled={sample} onClick={() => toggle("allowance")}>
                        Allow for a while
                      </MiniButton>
                    ) : null}
                    <MiniButton danger busy={pending === `r:${k.prefix}`} disabled={sample} onClick={() => void revoke(k)}>
                      Revoke
                    </MiniButton>
                  </>
                )}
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
            {k.allowance && k.allowance.expires_at > now ? <RunningAllowance row={k} now={now} onDone={onChanged} /> : null}
            <Rules row={k} models={models} />
            {k.onchain ? <OnchainLinks on={k.onchain} /> : null}
            {show === "chain" ? (
              <section className={styles.open} aria-label={`${k.name} on chain`}>
                <div className={styles.openHead}>
                  <p className={styles.openTitle}>On chain</p>
                  <MiniButton onClick={() => setPane(null)}>Close</MiniButton>
                </div>
                <div className={styles.chainPane}>
                  <Onchain agent={k} onChanged={onChanged} />
                </div>
              </section>
            ) : null}
            {show === "allowance" ? (
              <div className={`${styles.open} ${styles.editPane}`}>
                <AllowanceForm row={k} onClose={() => setPane(null)} onDone={onChanged} />
              </div>
            ) : null}
            {show === "rules" ? <EditAgent className={`${styles.open} ${styles.editPane}`} row={k} models={models} onClose={() => setPane(k.onchain ? { prefix: k.prefix, show: "chain" } : null)} onCancel={() => setPane(null)} onSaved={onChanged} /> : null}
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
                  <td data-label="Up to">{exactUsdc(a.needed_micro)}</td>
                  <td data-label="State">{approvalWords(a)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
