"use client";

/**
 * What waits for the owner on /app/agents (docs/agent-wallets.md, "Approvals"), one block per agent: approve or deny all
 * of an agent's requests or one of them, approve and stop asking for similar ones (with undo), or let the agent spend up
 * to an amount for a while. A request nobody decided in its hour leaves by itself and stays in the agent's spend log.
 */
import { useId, useState, type FormEvent } from "react";
import { askAboveFor, decidedText, exactUsdc, groupApprovals, readAllowance, requestsText, type ApprovalGroup } from "@/lib/cusp/approvals";
import type { ApiApproval, ApiKeyRow, ApiModel } from "@/lib/cusp/api-types";
import { dateTime, relTime } from "@/lib/cusp/format";
import { useAction, useApi, useNow } from "../api";
import { Field, Input, MiniButton } from "../ui";
import formStyles from "./AgentForm.module.css";
import styles from "./AgentWallets.module.css";

const timeOf = (at: number) => new Date(at).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
const untilOf = (at: number, now: number) => (at - now < 12 * 3_600_000 ? timeOf(at) : dateTime(at));

/** An ask-above amount the owner just raised, to undo. */
interface Raised {
  prefix: string;
  name: string;
  from: string;
  to: string;
}

export function ApprovalQueue({ rows, keys, models, onDone }: { rows: ApiApproval[]; keys: ApiKeyRow[]; models: ApiModel[] | null; onDone: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const now = useNow(5_000);
  const [raised, setRaised] = useState<Raised | null>(null);
  const groups = groupApprovals(rows, now);
  const all = groups.flatMap((g) => g.rows);
  const busy = pending !== null;
  // Undo is offered only while the amount is still the one that was set here.
  const undo = raised && keys.find((k) => k.prefix === raised.prefix)?.approval_above_micro === raised.to ? raised : null;

  async function decide(key: string, list: ApiApproval[], decision: "approve" | "deny") {
    const done = await run(key, () => api.decideApprovals(session!.token, list.map((a) => a.id), decision), (n) => decidedText(decision, n, list.length));
    if (done !== undefined) onDone();
  }
  async function similar(g: ApprovalGroup, a: ApiApproval) {
    const r = await run(`s:${a.id}`, () => api.approveSimilar(session!.token, a.id, askAboveFor(a.needed_micro)), "1 approved");
    if (!r) return;
    if (r.ask_above) setRaised({ prefix: g.prefix, name: g.name, from: r.ask_above.previous_micro, to: r.ask_above.micro });
    onDone();
  }
  async function takeBack(r: Raised) {
    if (!(await run("undo", () => api.updateAgent(session!.token, r.prefix, { approval_above_micro: r.from }), `${r.name} asks above ${exactUsdc(r.from)} again`))) return;
    setRaised(null);
    onDone();
  }

  if (!groups.length && !undo) return null;
  return (
    <div className={styles.asks}>
      {groups.length ? (
        <div className={styles.asksHead}>
          <div className={styles.askText}>
            <h3 className={styles.openTitle}>Waiting for your approval</h3>
            {groups.length > 1 ? (
              <span className={styles.left}>
                {groups.length} agents: {requestsText(all)}
              </span>
            ) : null}
          </div>
          {groups.length > 1 ? (
            <Pair label="every agent" n={all.length} busy={busy} on={pending} id="all" onDecide={(d) => void decide(`${d}:all`, all, d)} />
          ) : null}
        </div>
      ) : null}
      {undo ? (
        <div className={styles.notice} role="status">
          <span className={styles.askText}>
            {undo.name} now asks you only above {exactUsdc(undo.to)}. It was {exactUsdc(undo.from)}.
          </span>
          <div className={styles.actions}>
            <MiniButton busy={pending === "undo"} disabled={busy} onClick={() => void takeBack(undo)}>
              Undo
            </MiniButton>
            <MiniButton onClick={() => setRaised(null)}>Keep it</MiniButton>
          </div>
        </div>
      ) : null}
      {groups.map((g) => (
        <Group key={g.prefix} g={g} row={keys.find((k) => k.prefix === g.prefix)} models={models} now={now} busy={busy} pending={pending} onDecide={decide} onSimilar={similar} onDone={onDone} />
      ))}
    </div>
  );
}

function Pair({ label, n, id, busy, on, onDecide }: { label: string; n: number; id: string; busy: boolean; on: string | null; onDecide: (d: "approve" | "deny") => void }) {
  return (
    <div className={styles.actions} role="group" aria-label={`Decide every request of ${label}`}>
      <MiniButton solid busy={on === `approve:${id}`} disabled={busy} onClick={() => onDecide("approve")}>
        Approve all {n}
      </MiniButton>
      <MiniButton busy={on === `deny:${id}`} disabled={busy} onClick={() => onDecide("deny")}>
        Deny all {n}
      </MiniButton>
    </div>
  );
}

function Group({ g, row, models, now, busy, pending, onDecide, onSimilar, onDone }: { g: ApprovalGroup; row: ApiKeyRow | undefined; models: ApiModel[] | null; now: number; busy: boolean; pending: string | null; onDecide: (key: string, list: ApiApproval[], d: "approve" | "deny") => Promise<void>; onSimilar: (g: ApprovalGroup, a: ApiApproval) => Promise<void>; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [allow, setAllow] = useState(false);
  const listId = useId();
  const many = g.rows.length > 1;
  return (
    <div className={styles.group} data-asks={g.prefix}>
      <div className={styles.groupHead}>
        <div className={styles.askText}>
          <span>
            <b>{g.name}</b>: {requestsText(g.rows)}
          </span>
          {many ? (
            <button type="button" className={styles.toggle} aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
              {open ? "Hide the requests" : "Show each request"}
            </button>
          ) : null}
        </div>
        <div className={styles.actions}>
          {many ? <Pair label={g.name} n={g.rows.length} busy={busy} on={pending} id={g.prefix} onDecide={(d) => void onDecide(`${d}:${g.prefix}`, g.rows, d)} /> : null}
          {row ? <MiniButton onClick={() => setAllow(!allow)}>{allow ? "Close" : "Allow for a while"}</MiniButton> : null}
        </div>
      </div>
      {allow && row ? (
        <div className={styles.groupAllow}>
          <AllowanceForm row={row} suggest={g.totalMicro} onClose={() => setAllow(false)} onDone={onDone} />
        </div>
      ) : null}
      {open || !many ? (
        <ul className={styles.askList} id={listId}>
          {g.rows.map((a) => (
            <li className={styles.ask} key={a.id}>
              <div className={styles.askText}>
                <span>
                  Up to {exactUsdc(a.needed_micro)} on {models?.find((m) => m.id === a.model)?.name ?? a.model}
                </span>
                <span className={styles.left}>
                  Asked {relTime(Math.min(a.created_at, now - 1), now)}, open until {untilOf(a.expires_at, now)}
                </span>
                <span className={styles.left} hidden={!!row?.onchain}>
                  Stopping similar raises what it asks above{row?.approval_above_micro ? ` from ${exactUsdc(row.approval_above_micro, { unit: false })}` : ""} to {exactUsdc(askAboveFor(a.needed_micro))}
                </span>
              </div>
              <div className={styles.actions}>
                <MiniButton solid busy={pending === `approve:${a.id}`} disabled={busy} onClick={() => void onDecide(`approve:${a.id}`, [a], "approve")}>
                  Approve
                </MiniButton>
                <MiniButton busy={pending === `deny:${a.id}`} disabled={busy} onClick={() => void onDecide(`deny:${a.id}`, [a], "deny")}>
                  Deny
                </MiniButton>
                {/* The rules of an agent registered on Solana change only with its owner's signature. */}
                {row?.onchain ? null : (
                  <MiniButton busy={pending === `s:${a.id}`} disabled={busy} onClick={() => void onSimilar(g, a)}>
                    Approve and stop asking for similar
                  </MiniButton>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** "Allow up to X USDC more over the next N minutes without asking", for one agent. */
export function AllowanceForm({ row, suggest, onClose, onDone }: { row: ApiKeyRow; suggest?: string; onClose: () => void; onDone: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const id = useId();
  const [draft, setDraft] = useState({ amount: suggest ? exactUsdc(suggest, { unit: false }).replaceAll(",", "") : "", minutes: "60" });
  const [tried, setTried] = useState(false);
  const read = readAllowance(draft);
  const errors = tried ? read.errors : {};
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (read.errors.amount || read.errors.minutes) {
      setTried(true);
      document.getElementById(`${id}-${read.errors.amount ? "amount" : "minutes"}`)?.focus();
      return;
    }
    if (!(await run("allow", () => api.setAllowance(session!.token, row.prefix, read), `${row.name} can spend up to ${exactUsdc(read.amountMicro)} without asking`))) return;
    onDone();
    onClose();
  }
  const hint = (error?: string) => (error ? <span className={formStyles.error}>{error}</span> : undefined);
  return (
    <form className={styles.allow} onSubmit={(e) => void submit(e)} noValidate>
      <div>
        <p className={styles.openTitle}>Let {row.name} spend without asking, for a while</p>
        <p className={styles.left}>
          For requests above {exactUsdc(row.approval_above_micro ?? "0")}. Its daily, total and per-request caps still apply.
          {row.allowance ? ` This replaces the allowance running now, with ${exactUsdc(row.allowance.left_micro)} left.` : ""}
        </p>
      </div>
      <div className={styles.allowFields}>
        <Field label="Allow up to" htmlFor={`${id}-amount`} hint={hint(errors.amount)}>
          <Input id={`${id}-amount`} suffix="USDC more" inputMode="decimal" autoComplete="off" placeholder="0.05" value={draft.amount} aria-invalid={!!errors.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} />
        </Field>
        <Field label="Over the next" htmlFor={`${id}-minutes`} hint={hint(errors.minutes)}>
          <Input id={`${id}-minutes`} suffix="minutes" inputMode="numeric" autoComplete="off" value={draft.minutes} aria-invalid={!!errors.minutes} onChange={(e) => setDraft({ ...draft, minutes: e.target.value })} />
        </Field>
      </div>
      <div className={styles.actions}>
        <MiniButton type="submit" solid busy={pending === "allow"}>
          Allow
        </MiniButton>
        <MiniButton onClick={onClose}>Cancel</MiniButton>
      </div>
    </form>
  );
}

/** The allowance an agent has now: what is left of it, until when, and the way to end it. */
export function RunningAllowance({ row, now, onDone }: { row: ApiKeyRow; now: number; onDone: () => void }) {
  const { api, session } = useApi();
  const { run, pending } = useAction();
  const a = row.allowance!;
  async function end() {
    if (await run("end", () => api.setAllowance(session!.token, row.prefix, null), `${row.name} asks above ${exactUsdc(row.approval_above_micro ?? "0")} again`)) onDone();
  }
  return (
    <div className={styles.running}>
      <span className={styles.askText}>
        <span>
          May spend {exactUsdc(a.left_micro)} more without asking, until {untilOf(a.expires_at, now)}
        </span>
        <span className={styles.left}>
          {exactUsdc(a.used_micro, { unit: false })} of {exactUsdc(a.amount_micro)} spent, ends {relTime(Math.max(a.expires_at, now + 1), now)}
        </span>
      </span>
      <MiniButton busy={pending === "end"} onClick={() => void end()}>
        End now
      </MiniButton>
    </div>
  );
}
