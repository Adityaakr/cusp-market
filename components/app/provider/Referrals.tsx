"use client";

/**
 * Provider referrals (api/src/referrals): how they pay, a provider's invite link, each provider it invited with how far
 * it is and what it paid, the payouts, its badge and rank, and who invited it. Every number in the explanation comes
 * from the gateway. Opening an invite link keeps the code in this browser until the wallet that registers signs in,
 * then records the invite.
 */
import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "@/lib/cusp/api";
import type { ApiReferral, ApiReferralPayout, ApiReferralProgram, ApiReferrals } from "@/lib/cusp/api-types";
import { explorerUrl } from "@/lib/cusp/config";
import { addr, dateTime, num, tokens } from "@/lib/cusp/format";
import { bpsPct, INVITE_STORAGE_KEY, inviteCode, inviteRefusal, inviteUrl, per100, referralProgress, referralTag, rewardMoney, shareState } from "@/lib/cusp/referrals";
import { useApi, useCopy, useQuery, type Query } from "../api";
import { useToast } from "../Toast";
import { ActionButton, Empty, ErrorNote, Input, Meter, MiniButton, MiniLink, Note, Panel, Skeleton, Stat, StatGrid, StatusTag, ui } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import pages from "../pages.module.css";
import styles from "./Referrals.module.css";

const origin = () => (typeof window === "undefined" ? "https://cusp.fi" : window.location.origin);

export function useReferrals(authority: string | null, rev?: string): Query<ApiReferrals | null> {
  return useQuery((a) => a.referrals(authority ?? ""), [authority], { enabled: !!authority, refreshMs: 60_000, rev });
}

function ProviderName({ r }: { r: Pick<ApiReferral, "provider" | "name"> }) {
  return (
    <Link className={ui.rowLink} href={`/app/providers/${r.provider}`}>
      {r.name ?? addr(r.provider, 6)}
    </Link>
  );
}

/** What the invited provider gets for itself: a lower CUSP fee after probation. */
function rebateLine(r: ApiReferral, p: ApiReferralProgram): string {
  const b = r.rewards?.rebate;
  const cut = `${bpsPct(p.rebate_bps)} of what it earns back out of CUSP's fee`;
  if (!b?.from || !b.until) return `For its first ${p.rebate_days} days after probation it gets ${cut}.`;
  const sums = `${rewardMoney(b.earned_micro, p)} so far, ${rewardMoney(b.paid_micro, p)} paid`;
  return b.until > Date.now() ? `Until ${dateTime(b.until)} it gets ${cut}: ${sums}.` : `It got ${cut} until ${dateTime(b.until)}: ${sums}.`;
}

function InvitedBy({ r, program }: { r: ApiReferral; program?: ApiReferralProgram }) {
  const tag = referralTag(r);
  return (
    <p className={styles.inviter}>
      <span>
        Invited by <ProviderName r={r} /> on {dateTime(r.joined_at)}.
      </span>
      <StatusTag status={tag.status} label={tag.label} />
      <span>{referralProgress(r)}</span>
      {program ? <span>{rebateLine(r, program)}</span> : null}
    </p>
  );
}

/** What makes an invite count, in one place: the pages say it the same way. */
const howItCounts = (needed: number) => `An invite counts once that provider has finished probation and served ${num(needed)} correct requests to real buyers, as checked by the verifier.`;

/** On a provider's public record: who invited it and its invites. Hidden until there is a referral either way. */
export function ReferralsPanel({ authority, rev }: { authority: string; rev?: string }) {
  const q = useReferrals(authority, rev);
  if (q.error) {
    return (
      <Panel title="Referrals">
        <ErrorNote error={q.error} onRetry={q.reload} />
      </Panel>
    );
  }
  const d = q.data;
  if (!d || (!d.invited_by && !d.invites.length)) return null;
  return (
    <Panel title="Referrals" subtitle={howItCounts(d.needed)} flush>
      {d.invited_by ? (
        <div className={styles.pad}>
          <InvitedBy r={d.invited_by} program={d.program} />
        </div>
      ) : null}
      {d.invites.length ? <InviteTable invites={d.invites} program={d.program} /> : null}
    </Panel>
  );
}

/** On a provider's public page: the recruiter badge and its place in the operator queue, once an invite counted. */
export function RecruiterTags({ authority, rev }: { authority: string; rev?: string }) {
  const r = useReferrals(authority, rev).data?.recruiter;
  if (!r) return null;
  return (
    <>
      <Link href="/app/leaderboard/referrals" title={`${num(r.counted)} invited ${r.counted === 1 ? "provider" : "providers"} counted`}>
        <StatusTag status="registered" label={`Recruiter, rank ${num(r.rank)}`} />
      </Link>
      {r.priority ? (
        <Link href="/app/leaderboard/referrals#queue" title="Listed ahead of providers without a counted invite when CUSP admits invited operators">
          <StatusTag status="unregistered" label="Queue priority" />
        </Link>
      ) : null}
    </>
  );
}

/** How referrals pay, with every number read from the gateway. */
export function HowItPays({ p }: { p: ApiReferralProgram }) {
  const x = per100(p);
  const money = (n: number) => `${n.toFixed(2)} ${p.currency}`;
  return (
    <Panel
      title="How referrals pay"
      subtitle={`Invite another provider and get ${bpsPct(p.share_bps)} of what it earns for ${num(p.share_days)} days. It comes out of CUSP's ${bpsPct(p.fee_bps)} fee, never out of that provider's pay. Everything here is on Solana ${p.cluster}: ${p.currency} has no cash value.`}
    >
      <ol className={styles.steps}>
        <li>
          <h3>1. They join with your link</h3>
          <p>They register their own node with their own wallet. One provider has one inviter, for good.</p>
        </li>
        <li>
          <h3>2. They serve {tokens(p.threshold_tokens)} tokens</h3>
          <p>Your share starts once they have finished probation and served {num(p.threshold_tokens)} tokens to independent buyers, each answer passed by the verifier.</p>
        </li>
        <li>
          <h3>3. You are paid daily</h3>
          <p>
            {bpsPct(p.share_bps)} of what they earn from then on, for {num(p.share_days)} days, sent to your provider wallet. Each day&apos;s work is paid after {num(p.review_days)} more full {p.review_days === 1 ? "day" : "days"} of checks.
          </p>
        </li>
      </ol>
      <div className={styles.columns}>
        <div>
          <h3 className={styles.label}>Of each 100 {p.currency} they earn</h3>
          <dl className={styles.split}>
            <div>
              <dt>They keep</dt>
              <dd>{money(100)}</dd>
            </div>
            <div>
              <dt>CUSP&apos;s fee, paid by the buyer</dt>
              <dd>{money(x.fee)}</dd>
            </div>
            <div>
              <dt>You get, from that fee</dt>
              <dd>{money(x.share)}</dd>
            </div>
            <div>
              <dt>They get back, first {num(p.rebate_days)} days after probation</dt>
              <dd>{money(x.rebate)}</dd>
            </div>
          </dl>
        </div>
        <div>
          <h3 className={styles.label}>What else you get</h3>
          <ul className={styles.perks}>
            <li>A Recruiter badge on your public page and a place on the referrals leaderboard</li>
            <li>A record on your Solana Agent Registry entry for each invite that counts</li>
            <li>A place ahead of providers without a counted invite when CUSP admits invited operators</li>
          </ul>
        </div>
        <div>
          <h3 className={styles.label}>What they get</h3>
          <ul className={styles.perks}>
            <li>A small lead in routing for their first {num(p.correct_requests)} requests, while they pass every check</li>
            <li>
              {bpsPct(p.rebate_bps)} off CUSP&apos;s fee for {num(p.rebate_days)} days after probation, paid back to their wallet
            </li>
          </ul>
        </div>
      </div>
      <details className={styles.rules}>
        <summary>What does not count</summary>
        <p>
          Requests from you, from them, or from a buyer who shares a wallet, a network or a source of funds with either of you. Requests paid with free credits, refunded, or not passed by the verifier. If the verifier flags the provider, your share stops for good and the last {num(p.flag_lookback_days)} days are taken back from later payouts. One referrer is paid at most {rewardMoney(p.cap_micro, p)} in {num(p.cap_days)} days; the rest waits. Payouts under {rewardMoney(p.min_payout_micro, p)} wait until they add up.
        </p>
      </details>
    </Panel>
  );
}

/** The Referrals page for someone who runs no node yet: how it pays, and the way in. */
export function ReferralsIntro({ signedIn }: { signedIn: boolean }) {
  const modal = useWalletModal();
  const q = useQuery((a) => a.referralProgram(), []);
  return (
    <>
      {q.data ? (
        <section className={pages.section}>
          <HowItPays p={q.data} />
        </section>
      ) : q.data === undefined && !q.error ? (
        <section className={pages.section}>
          <Skeleton h={260} />
        </section>
      ) : null}
      <section className={pages.section}>
        <Panel title="Become a provider" subtitle="Invite links belong to providers. Connect a node that serves a model, and your link is ready on this page.">
          <div className={styles.actions}>
            <MiniLink href="/app/provider" solid>
              Become a provider
            </MiniLink>
            <MiniLink href="/app/leaderboard/referrals">Referrals leaderboard</MiniLink>
            {signedIn ? null : <MiniButton onClick={modal.open}>Already one? Sign in</MiniButton>}
          </div>
        </Panel>
      </section>
    </>
  );
}

/** One line on the Activity page, pointing at the Referrals page. */
export function ReferralsLine({ authority, mine, rev }: { authority: string; mine: boolean; rev?: string }) {
  const d = useReferrals(authority, rev).data;
  if (!d || (!mine && !d.totals.joined)) return null;
  return (
    <p className={styles.line}>
      {d.totals.joined ? `${num(d.totals.joined)} joined through ${mine ? "your" : "this provider's"} invite, ${num(d.totals.counted)} counted.` : "Know another provider? Invite them."}{" "}
      <Link className={ui.linkish} href={mine ? "/app/provider/referrals" : `/app/provider/referrals?provider=${authority}`}>
        Referrals
      </Link>
    </p>
  );
}

/** The Referrals page of the console. `mine`: the link and code, and accepting someone else's code. */
export function ReferralsBody({ authority, mine, rev }: { authority: string; mine: boolean; rev?: string }) {
  const q = useReferrals(authority, rev);
  if (q.error) {
    return (
      <section className={pages.section}>
        <ErrorNote error={q.error} onRetry={q.reload} />
      </section>
    );
  }
  const d = q.data;
  if (d === undefined) {
    return (
      <section className={pages.section}>
        <Skeleton h={220} />
      </section>
    );
  }
  if (!d) {
    return (
      <section className={pages.section}>
        <Empty title="Referrals are not available here">{q.source === "sample" ? "Connect a gateway in Settings to make an invite link." : "This gateway does not serve referrals yet."}</Empty>
      </section>
    );
  }
  const p = d.program;
  return (
    <>
      {p ? (
        <section className={pages.section}>
          <HowItPays p={p} />
        </section>
      ) : null}
      {mine ? (
        <section className={pages.section}>
          <Panel title="Invite a provider" subtitle="Send the link, or the code. Whoever registers with it is recorded as invited by you, on both your records.">
            <InviteLink authority={authority} code={d.code} onMade={q.reload} />
          </Panel>
        </section>
      ) : null}
      <section className={pages.section}>
        <StatGrid cols={p ? 4 : 3}>
          <Stat label="Joined" value={num(d.totals.joined)} hint={`${num(d.totals.opened)} ${d.totals.opened === 1 ? "network" : "networks"} opened the link`} />
          <Stat label="Counted" value={num(d.totals.counted)} hint="Finished probation and served real buyers" />
          {p ? (
            <>
              <Stat label={`Earned, ${p.currency}`} value={rewardMoney(d.earned_micro ?? "0", p).split(" ")[0]} hint={`${bpsPct(p.share_bps)} of what counted invites earn`} />
              <Stat label={`Paid, ${p.currency}`} value={rewardMoney(d.paid_micro ?? "0", p).split(" ")[0]} hint={mine ? "Sent to your provider wallet" : "Sent to its wallet"} />
            </>
          ) : (
            <Stat label="Opened the link" value={num(d.totals.opened)} hint="Networks that opened the invite link" />
          )}
        </StatGrid>
      </section>
      <section className={pages.section}>
        <Panel title={mine ? "Providers you invited" : "Providers it invited"} subtitle={`${howItCounts(d.needed)} Inviting yourself, or a provider on your network or nodes, does not count.`} flush>
          {d.invites.length ? (
            <InviteTable invites={d.invites} program={p} />
          ) : (
            <div className={styles.pad}>
              <Empty title={mine ? "Nobody has joined through your invite yet" : "Nobody has joined through its invite yet"} />
            </div>
          )}
        </Panel>
      </section>
      {p ? (
        <section className={pages.section}>
          <Panel title="Payouts" subtitle={`One transfer a day in ${p.currency}, with what each part was for.`} flush>
            {d.payouts?.length ? (
              <PayoutTable payouts={d.payouts} program={p} names={new Map([...d.invites, ...(d.invited_by ? [d.invited_by] : [])].map((r) => [r.provider, r.name]))} />
            ) : (
              <div className={styles.pad}>
                <Empty title="No payouts yet">The first one follows the day an invite passes {tokens(p.threshold_tokens)} tokens and earns enough to send.</Empty>
              </div>
            )}
          </Panel>
        </section>
      ) : null}
      {p ? (
        <section className={pages.section}>
          <Panel title={mine ? "Your standing" : "Its standing"} actions={<MiniLink href="/app/leaderboard/referrals">Referrals leaderboard</MiniLink>}>
            <Standing d={d} authority={authority} mine={mine} onLinked={q.reload} />
          </Panel>
        </section>
      ) : null}
      {d.invited_by || mine ? (
        <section className={pages.section}>
          <Panel title={mine ? "Who invited you" : "Who invited it"} subtitle={d.invited_by ? undefined : "Joined because another provider invited you? Enter their code within 14 days of first serving."}>
            {d.invited_by ? <InvitedBy r={d.invited_by} program={p} /> : <AcceptCode authority={authority} onAccepted={q.reload} />}
          </Panel>
        </section>
      ) : null}
    </>
  );
}

/** Correct requests so far against the number an invite needs. */
function Served({ r }: { r: ApiReferral }) {
  const { correct_requests: n, needed } = r.progress;
  const have = Math.min(n, needed);
  return (
    <span className={styles.served}>
      <span>
        {num(have)} <span className={ui.muted}>of {num(needed)}</span>
      </span>
      <Meter value={have} max={needed} tone={have >= needed ? "green" : "black"} label={`Correct requests to real buyers: ${num(have)} of ${num(needed)}`} />
    </span>
  );
}

/** Checked tokens so far against what starts the referrer's share. */
function Tokens({ r }: { r: ApiReferral }) {
  const w = r.rewards;
  if (!w) return <span className={ui.muted}>—</span>;
  const have = Math.min(w.tokens, w.threshold);
  return (
    <span className={styles.served}>
      <span>
        {tokens(w.tokens)} <span className={ui.muted}>{w.started_at ? "served" : `of ${tokens(w.threshold)}`}</span>
      </span>
      <Meter value={have} max={w.threshold} tone={have >= w.threshold ? "green" : "black"} label={`Checked tokens to independent buyers: ${num(have)} of ${num(w.threshold)}`} />
      {w.tokens_left_out ? <span className={ui.cellSub}>{tokens(w.tokens_left_out)} more did not count</span> : null}
    </span>
  );
}

function InviteTable({ invites, program }: { invites: ApiReferral[]; program?: ApiReferralProgram }) {
  return (
    <div className={ui.fit}>
      <table className={ui.table}>
        <thead>
          <tr>
            <th>Provider</th>
            <th>Probation</th>
            <th>Correct requests</th>
            {program ? <th>Tokens served</th> : null}
            {program ? <th>Share</th> : null}
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {invites.map((r) => {
            const tag = referralTag(r);
            // Said only when the columns do not already say it.
            const why = r.state === "not_counted" ? referralProgress(r) : r.state === "waiting" && r.progress.recent_fault ? "Held back by a failed check in the last 30 days." : null;
            return (
              <tr key={r.provider}>
                <td data-label="Provider" data-wide>
                  <span className={ui.cellStack}>
                    <ProviderName r={r} />
                    <span className={ui.cellSub}>Joined {dateTime(r.joined_at)}</span>
                  </span>
                </td>
                <td data-label="Probation">{r.state === "not_registered" ? <span className={ui.muted}>Not registered on chain yet</span> : r.progress.probation_passed ? "Finished" : "In progress"}</td>
                <td data-label="Correct requests">
                  <Served r={r} />
                </td>
                {program ? (
                  <td data-label="Tokens served">
                    <Tokens r={r} />
                  </td>
                ) : null}
                {program ? (
                  <td data-label="Share">
                    {r.rewards && r.state !== "not_counted" ? (
                      <span className={ui.cellStack}>
                        <span>{rewardMoney(r.rewards.earned_micro, program)}</span>
                        <span className={ui.cellSub}>{shareState(r.rewards)}</span>
                      </span>
                    ) : (
                      <span className={ui.muted}>None</span>
                    )}
                  </td>
                ) : null}
                <td data-label="State">
                  <span className={styles.state}>
                    <StatusTag status={tag.status} label={tag.label} />
                    {why ? <span className={ui.cellSub}>{why}</span> : null}
                    {r.rewards?.record ? (
                      <a className={ui.linkish} href={explorerUrl("tx", r.rewards.record.signature, program?.cluster)} target="_blank" rel="noreferrer">
                        Registry record
                      </a>
                    ) : null}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PayoutTable({ payouts, program, names }: { payouts: ApiReferralPayout[]; program: ApiReferralProgram; names: Map<string, string | null> }) {
  return (
    <div className={ui.fit}>
      <table className={ui.table}>
        <thead>
          <tr>
            <th>Work before</th>
            <th>Amount</th>
            <th>For</th>
            <th>Transaction</th>
          </tr>
        </thead>
        <tbody>
          {payouts.map((o) => (
            <tr key={o.day}>
              <td data-label="Work before">{new Date(o.day * 86_400_000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })} UTC</td>
              <td data-label="Amount">{rewardMoney(o.amount_micro, program)}</td>
              <td data-label="For" data-wide>
                <span className={ui.cellStack}>
                  {o.lines.map((l) => (
                    <span key={`${l.provider}${l.role}`} className={ui.cellSub}>
                      {l.amount_micro.startsWith("-")
                        ? `${rewardMoney(l.amount_micro.slice(1), program)} taken back: work by ${names.get(l.provider) ?? addr(l.provider, 6)} that was refunded or flagged`
                        : l.role === "referrer"
                          ? `${bpsPct(program.share_bps)} of ${rewardMoney(l.basis_micro, program)} earned by ${names.get(l.provider) ?? addr(l.provider, 6)}, ${tokens(l.tokens)} tokens`
                          : `${bpsPct(program.rebate_bps)} of its own ${rewardMoney(l.basis_micro, program)}, back from CUSP's fee`}
                    </span>
                  ))}
                </span>
              </td>
              <td data-label="Transaction">
                {o.signature ? (
                  <a className={`${ui.linkish} ${ui.mono}`} href={explorerUrl("tx", o.signature, program.cluster)} target="_blank" rel="noreferrer">
                    {addr(o.signature, 6)}
                  </a>
                ) : (
                  <span className={ui.muted}>Being sent</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Badge, rank and queue priority, and the registry entry that referral records are written to. */
function Standing({ d, authority, mine, onLinked }: { d: ApiReferrals; authority: string; mine: boolean; onLinked: () => void }) {
  const r = d.recruiter;
  return (
    <div className={styles.block}>
      {r ? (
        <p className={styles.inviter}>
          <StatusTag status="registered" label="Recruiter" />
          <span>
            Rank {num(r.rank)} of {num(r.of)} on the referrals leaderboard, with {num(r.counted)} counted. Listed in the operator queue ahead of providers without a counted invite.
          </span>
        </p>
      ) : (
        <p className={styles.inviter}>{mine ? "Your" : "The"} Recruiter badge, leaderboard rank and queue priority come with the first invite that counts.</p>
      )}
      {d.agent ? (
        <p className={styles.inviter}>
          <span>Referral records go to this Solana Agent Registry entry:</span>
          <a className={`${ui.linkish} ${ui.mono}`} href={explorerUrl("address", d.agent, d.program?.cluster)} target="_blank" rel="noreferrer">
            {addr(d.agent, 6)}
          </a>
        </p>
      ) : mine ? (
        <LinkAgent authority={authority} onLinked={onLinked} />
      ) : null}
    </div>
  );
}

function LinkAgent({ authority, onLinked }: { authority: string; onLinked: () => void }) {
  const { api } = useApi();
  const withSession = useSessionAction();
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const asset = v.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(asset)) return setNote("Enter the entry's address on Solana.");
    setBusy(true);
    setNote(null);
    try {
      if (await withSession((t) => api.linkAgent(t, authority, asset))) onLinked();
    } catch (err) {
      setNote(inviteRefusal(err instanceof ApiError ? err.code : undefined, err instanceof Error ? err.message : "Could not link the entry"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className={styles.block} onSubmit={(e) => void submit(e)}>
      <p className={styles.inviter}>Have an entry on the Solana Agent Registry? Link it, and CUSP writes a record to it for each invite that counts.</p>
      <div className={styles.accept}>
        <Input placeholder="Registry entry address" value={v} onChange={(e) => setV(e.target.value)} aria-label="Registry entry address" spellCheck={false} />
        <MiniButton type="submit" busy={busy}>
          Link entry
        </MiniButton>
      </div>
      {note ? <p className={pages.fine} role="status">{note}</p> : null}
    </form>
  );
}

/** Signs in when needed, then runs `fn` with the session token. */
function useSessionAction() {
  const { session, signIn } = useApi();
  return async <T,>(fn: (token: string) => Promise<T>): Promise<T | null> => {
    const s = session ?? (await signIn());
    return s ? fn(s.token) : null;
  };
}

function InviteLink({ authority, code, onMade }: { authority: string; code: string | null; onMade: () => void }) {
  const { api } = useApi();
  const withSession = useSessionAction();
  const copy = useCopy();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      if (await withSession((t) => api.referralCode(t, authority))) onMade();
    } catch (e) {
      toast.push({ tone: "error", title: e instanceof Error ? e.message : "Could not make the invite link" });
    } finally {
      setBusy(false);
    }
  };
  if (!code) {
    return (
      <div className={styles.block}>
        <div>
          <ActionButton busy={busy} onClick={() => void make()}>
            Make my invite link
          </ActionButton>
        </div>
      </div>
    );
  }
  const url = inviteUrl(origin(), code);
  return (
    <div className={styles.invite}>
      <div className={styles.block}>
        <span className={styles.label}>Invite link</span>
        <div className={styles.link}>
          <code>{url}</code>
          <MiniButton solid onClick={() => copy(url, "Invite link copied")}>
            Copy link
          </MiniButton>
        </div>
      </div>
      <div className={styles.block}>
        <span className={styles.label}>Invite code</span>
        <div className={styles.link}>
          <code className={styles.code}>{code}</code>
          <MiniButton onClick={() => copy(code, "Invite code copied")}>Copy code</MiniButton>
        </div>
      </div>
    </div>
  );
}

function AcceptCode({ authority, onAccepted }: { authority: string; onAccepted: () => void }) {
  const { api } = useApi();
  const withSession = useSessionAction();
  const toast = useToast();
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const code = inviteCode(v);
    if (!code) return setNote("An invite code is 8 letters and digits.");
    setBusy(true);
    setNote(null);
    try {
      const r = await withSession((t) => api.acceptInvite(t, code));
      if (r) {
        toast.push({ tone: "success", title: `Recorded: invited by ${r.invited_by.name ?? addr(r.invited_by.provider, 6)}` });
        onAccepted();
      }
    } catch (err) {
      setNote(inviteRefusal(err instanceof ApiError ? err.code : undefined, err instanceof Error ? err.message : "Could not record the invite"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className={styles.block} onSubmit={(e) => void submit(e)} aria-label={`Invite code for ${addr(authority, 6)}`}>
      <div className={styles.accept}>
        <Input placeholder="Invite code" value={v} onChange={(e) => setV(e.target.value)} aria-label="Invite code" spellCheck={false} autoCapitalize="characters" />
        <MiniButton type="submit" busy={busy}>
          Record invite
        </MiniButton>
      </div>
      {note ? <p className={pages.fine} role="status">{note}</p> : null}
    </form>
  );
}

function readStored(): string | null {
  try {
    return inviteCode(window.localStorage.getItem(INVITE_STORAGE_KEY));
  } catch {
    return null;
  }
}
function forget() {
  try {
    window.localStorage.removeItem(INVITE_STORAGE_KEY);
  } catch {
    /* storage off: nothing kept */
  }
}

/**
 * On the provider console: an invite link (`?invite=CODE`) is kept in this browser and its opening recorded; once a
 * wallet is signed in, the invite is accepted for it. Says who invited and what is still needed.
 */
export function InviteCapture() {
  const { api, session, signIn, signingIn, bump } = useApi();
  const { publicKey } = useWallet();
  const modal = useWalletModal();
  const toast = useToast();
  const params = useSearchParams();
  const [code, setCode] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const tried = useRef<string | null>(null);

  useEffect(() => {
    const fromLink = inviteCode(params.get("invite"));
    if (fromLink) {
      try {
        window.localStorage.setItem(INVITE_STORAGE_KEY, fromLink);
      } catch {
        /* kept for this page only */
      }
      if (api.baseUrl) api.openInvite(fromLink).catch(() => undefined);
    }
    setCode(fromLink ?? readStored());
  }, [params, api]);

  const who = useQuery(async (a) => ({ data: await a.invite(code ?? ""), source: "live" as const }), [code], { enabled: !!code && !!api.baseUrl });
  const referrer = who.data?.provider ?? null;
  const name = who.data ? (who.data.name ?? addr(who.data.provider, 6)) : null;
  const wallet = publicKey?.toBase58() ?? null;

  useEffect(() => {
    if (!code || !session || !referrer || tried.current === `${code}:${session.account}`) return;
    tried.current = `${code}:${session.account}`;
    if (session.account === referrer) {
      setNote("This is your own invite link. Share it with another provider.");
      return;
    }
    api
      .acceptInvite(session.token, code)
      .then((r) => {
        forget();
        setCode(null);
        toast.push({ tone: "success", title: `Recorded: invited by ${r.invited_by.name ?? addr(r.invited_by.provider, 6)}` });
        bump();
      })
      .catch((e: unknown) => {
        const c = e instanceof ApiError ? e.code : undefined;
        // A refusal that will not change is final: stop asking. Anything else is tried again on the next sign-in.
        if (c && c !== "invite_not_found") forget();
        setNote(inviteRefusal(c, e instanceof Error ? e.message : "Could not record the invite"));
      });
  }, [code, session, referrer, api, toast, bump]);

  if (who.error instanceof ApiError && who.error.status === 404) {
    return <Note tone="warn">This invite link does not belong to any provider. Check the link you were sent.</Note>;
  }
  if (note) return <Note>{note}</Note>;
  if (!code || !name) return null;
  return (
    <Note tone="info">
      {name} invited you to run a node on CUSP.{" "}
      {session
        ? "Recording the invite for your wallet…"
        : wallet
          ? (
            <>
              Sign in with the wallet you register as a provider to record the invite.{" "}
              <MiniButton busy={signingIn} onClick={() => void signIn()}>
                Sign in
              </MiniButton>
            </>
          )
          : (
            <>
              Connect the wallet you will register as a provider to record the invite.{" "}
              <MiniButton onClick={modal.open}>Connect wallet</MiniButton>
            </>
          )}
    </Note>
  );
}
