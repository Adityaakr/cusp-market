"use client";

/**
 * Provider referrals (api/src/referrals): a provider's invite link, who invited it, and each provider it invited with
 * where that referral stands. Opening an invite link keeps the code in this browser until the wallet that registers
 * signs in, then records the invite. Referrals are only tracked here: no amount is shown or promised.
 */
import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "@/lib/cusp/api";
import type { ApiReferral, ApiReferrals } from "@/lib/cusp/api-types";
import { addr, dateTime, num } from "@/lib/cusp/format";
import { INVITE_STORAGE_KEY, inviteCode, inviteRefusal, inviteUrl, referralProgress, referralTag } from "@/lib/cusp/referrals";
import { useApi, useCopy, useQuery, type Query } from "../api";
import { useToast } from "../Toast";
import { ActionButton, Empty, ErrorNote, Input, Meter, MiniButton, Note, Panel, Skeleton, Stat, StatGrid, StatusTag, ui } from "../ui";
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

function InvitedBy({ r }: { r: ApiReferral }) {
  const tag = referralTag(r);
  return (
    <p className={styles.inviter}>
      <span>
        Invited by <ProviderName r={r} /> on {dateTime(r.joined_at)}.
      </span>
      <StatusTag status={tag.status} label={tag.label} />
      <span>{referralProgress(r)}</span>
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
          <InvitedBy r={d.invited_by} />
        </div>
      ) : null}
      {d.invites.length ? <InviteTable invites={d.invites} /> : null}
    </Panel>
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
  return (
    <>
      {mine ? (
        <section className={pages.section}>
          <Panel title="Invite a provider" subtitle="Send the link, or the code. Whoever registers with it is recorded as invited by you, on both your records.">
            <InviteLink authority={authority} code={d.code} onMade={q.reload} />
          </Panel>
        </section>
      ) : null}
      <section className={pages.section}>
        <StatGrid cols={3}>
          <Stat label="Opened the link" value={num(d.totals.opened)} hint="Networks that opened the invite link" />
          <Stat label="Joined" value={num(d.totals.joined)} hint="Registered on chain through the invite" />
          <Stat label="Counted" value={num(d.totals.counted)} hint="Finished probation and served real buyers" />
        </StatGrid>
      </section>
      <section className={pages.section}>
        <Panel title={mine ? "Providers you invited" : "Providers it invited"} subtitle={`${howItCounts(d.needed)} Inviting yourself, or a provider on your network or nodes, does not count.`} flush>
          {d.invites.length ? (
            <InviteTable invites={d.invites} />
          ) : (
            <div className={styles.pad}>
              <Empty title={mine ? "Nobody has joined through your invite yet" : "Nobody has joined through its invite yet"} />
            </div>
          )}
        </Panel>
      </section>
      {d.invited_by || mine ? (
        <section className={pages.section}>
          <Panel title={mine ? "Who invited you" : "Who invited it"} subtitle={d.invited_by ? undefined : "Joined because another provider invited you? Enter their code within 14 days of first serving."}>
            {d.invited_by ? <InvitedBy r={d.invited_by} /> : <AcceptCode authority={authority} onAccepted={q.reload} />}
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

function InviteTable({ invites }: { invites: ApiReferral[] }) {
  return (
    <div className={ui.fit}>
      <table className={ui.table}>
        <thead>
          <tr>
            <th>Provider</th>
            <th>Joined</th>
            <th>Probation</th>
            <th>Correct requests</th>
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
                    <span className={`${ui.cellSub} ${ui.mono}`}>{addr(r.provider, 6)}</span>
                  </span>
                </td>
                <td data-label="Joined">{dateTime(r.joined_at)}</td>
                <td data-label="Probation">{r.state === "not_registered" ? <span className={ui.muted}>Not registered on chain yet</span> : r.progress.probation_passed ? "Finished" : "In progress"}</td>
                <td data-label="Correct requests">
                  <Served r={r} />
                </td>
                <td data-label="State">
                  <span className={styles.state}>
                    <StatusTag status={tag.status} label={tag.label} />
                    {why ? <span className={ui.cellSub}>{why}</span> : null}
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
