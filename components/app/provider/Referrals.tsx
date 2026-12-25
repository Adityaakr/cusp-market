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
import { ActionButton, ErrorNote, Input, MiniButton, Note, Panel, Skeleton, Stat, StatGrid, StatusTag, ui } from "../ui";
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

/**
 * The referrals panel: on the provider console (`mine`: the link, making it, accepting someone else's code) and on the
 * public record (who invited the provider and its invites). Hidden when the gateway does not serve referrals.
 */
export function ReferralsPanel({ authority, mine, rev }: { authority: string; mine: boolean; rev?: string }) {
  const q = useReferrals(authority, rev);
  if (q.error) {
    return (
      <Panel title="Referrals">
        <ErrorNote error={q.error} onRetry={q.reload} />
      </Panel>
    );
  }
  if (q.data === undefined) {
    return (
      <Panel title="Referrals">
        <Skeleton h={80} />
      </Panel>
    );
  }
  const d = q.data;
  // Nothing to show on someone else's record until it has a referral either way.
  if (!d || (!mine && !d.invited_by && !d.invites.length)) return null;
  return (
    <Panel
      title="Referrals"
      subtitle={`Referrals are tracked. An invite counts once the provider who joined through it has finished probation and served ${num(d.needed)} correct requests to real buyers, as checked by the verifier. Inviting yourself, or a provider on your network or nodes, does not count.`}
    >
      <div className={pages.stack}>
        {d.invited_by ? <InvitedBy r={d.invited_by} /> : null}
        {mine ? <InviteLink authority={authority} code={d.code} onMade={q.reload} /> : null}
        <StatGrid cols={3}>
          <Stat label="Opened the link" value={num(d.totals.opened)} hint="Networks that opened the invite link" />
          <Stat label="Joined" value={num(d.totals.joined)} hint="Registered on chain through the invite" />
          <Stat label="Counted" value={num(d.totals.counted)} hint="Finished probation and served real buyers" />
        </StatGrid>
        {d.invites.length ? <InviteTable invites={d.invites} /> : <p className={pages.fine}>{mine ? "Nobody has joined through your invite yet." : "Nobody has joined through this provider's invite yet."}</p>}
        {mine && !d.invited_by ? <AcceptCode authority={authority} onAccepted={q.reload} /> : null}
      </div>
    </Panel>
  );
}

function InviteTable({ invites }: { invites: ApiReferral[] }) {
  return (
    <div className={ui.tableWrap}>
      <table className={ui.table}>
        <thead>
          <tr>
            <th>Provider</th>
            <th>Joined</th>
            <th>Where it stands</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {invites.map((r) => {
            const tag = referralTag(r);
            return (
              <tr key={r.provider}>
                <td>
                  <span className={ui.cellStack}>
                    <ProviderName r={r} />
                    <span className={`${ui.cellSub} ${ui.mono}`}>{addr(r.provider, 6)}</span>
                  </span>
                </td>
                <td>{dateTime(r.joined_at)}</td>
                <td>{referralProgress(r)}</td>
                <td>
                  <StatusTag status={tag.status} label={tag.label} />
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
        <p className={pages.fine}>Make a link to invite other providers. Whoever registers through it is recorded as invited by you, on both your records.</p>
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
    <div className={styles.block}>
      <div className={styles.link}>
        <code>{url}</code>
        <MiniButton onClick={() => copy(url, "Invite link copied")}>Copy link</MiniButton>
      </div>
      <p className={pages.fine}>
        Invite code <span className={ui.mono}>{code}</span>{" "}
        <MiniButton onClick={() => copy(code, "Invite code copied")}>Copy code</MiniButton>
      </p>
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
      <p className={pages.fine}>Joined because another provider invited you? Enter their code within 14 days of first serving.</p>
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
