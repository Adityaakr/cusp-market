"use client";

/**
 * Credits: what is left, held and spent; Top up from the wallet in USDC (credited 1:1); free credits when the balance
 * is nearly empty; the latest charges and deposits; and, for agents, paying per request with a payment session.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import type { ApiAccount } from "@/lib/cusp/api-types";
import { canClaim, coinName } from "@/lib/cusp/credits";
import { microCredits, microUsdc, relTime, tokens } from "@/lib/cusp/format";
import { Updated, useApi, useNow, useQuery } from "../api";
import { SignInGate } from "../SignInGate";
import { Empty, ErrorNote, KV, MiniLink, PageHeader, Panel, Skeleton, SourceTag, Stat, StatGrid, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Account.module.css";
import { ClaimCredits } from "./ClaimCredits";
import { TopUp } from "./TopUp";

export function CreditsView() {
  const { api } = useApi();
  return (
    <>
      <PageHeader
        eyebrow="developer"
        title="Credits"
        tag={<SourceTag source={api.source} />}
        description="Every request is billed per token at the provider's posted price, plus 3% for CUSP's fee and the model developer's share. The worst case is held while a request runs, and the actual cost is charged when it ends."
        actions={
          <>
            <MiniLink href="#top-up" solid>
              Top up
            </MiniLink>
            <MiniLink href="/app/activity">See every request</MiniLink>
          </>
        }
      />
      <SignInGate title="Sign in to see your credits" body="Sign in with your wallet to top up, or claim free credits to start.">
        <CreditsBody />
      </SignInGate>
    </>
  );
}

type Row = { at: number; key: string; what: ReactNode; detail: ReactNode; amount: ReactNode };

const b0 = (b: ApiAccount["balance"] | undefined) => (b ? `${b.creditsMicro}:${b.heldMicro}:${b.spentMicro}` : undefined);

function CreditsBody() {
  const { session } = useApi();
  const token = session?.token ?? null;
  const account = useQuery((a) => a.account(token), [token], { refreshMs: 5_000 });
  // A charge or a top-up moves the balance: that is when the list below has something new.
  const rev = b0(account.data?.balance);
  const usage = useQuery((a) => a.usage(token, { limit: 8 }), [token], { rev, refreshMs: 30_000 });
  const deposits = useQuery((a) => a.deposits(token).catch(() => ({ data: [], source: "live" as const })), [token], { rev, refreshMs: 15_000 });
  const now = useNow(30_000);
  const b = account.data?.balance;

  if (account.error) return <ErrorNote error={account.error} onRetry={account.reload} />;

  const rows: Row[] = [
    ...(usage.data ?? []).map((u) => ({
      at: u.created_at,
      key: u.id,
      what: (
        <Link className={ui.rowLink} href={`/app/receipts/${u.id}`}>
          {u.model}
        </Link>
      ),
      detail: u.prompt_tokens == null ? "—" : `${tokens(u.prompt_tokens)} / ${tokens(u.completion_tokens)} tokens`,
      amount: u.status === "ok" ? `−${microUsdc(u.billed_micro)}` : <StatusTag status="error" label={u.status} />,
    })),
    ...(deposits.data ?? []).map((d) => ({
      at: d.created_at,
      key: d.signature,
      what: (
        <a className={ui.rowLink} href={d.explorer} target="_blank" rel="noreferrer">
          Top up, {coinName(d.mint_name)} ↗
        </a>
      ),
      detail: d.credited ? "credited" : "confirming",
      amount: <span className={styles.plus}>+{microUsdc(d.amount_micro)}</span>,
    })),
  ]
    .sort((x, y) => y.at - x.at)
    .slice(0, 10);

  return (
    <>
      {b && canClaim(b) ? (
        <section className={pages.section}>
          <Panel title="Free credits" subtitle="Claim free credits for this wallet to start.">
            <ClaimCredits />
          </Panel>
        </section>
      ) : null}
      <section className={pages.section}>
        <StatGrid cols={3}>
          <Stat
            label="Available"
            value={b ? microCredits(b.creditsMicro) : null}
            hint={
              <a className={ui.linkish} href="#top-up">
                Top up
              </a>
            }
          />
          <Stat label="Held for requests in flight" value={b ? microCredits(b.heldMicro) : null} />
          <Stat label="Spent" value={b ? microCredits(b.spentMicro) : null} />
        </StatGrid>
      </section>

      <section className={pages.section} id="top-up">
        <div className={pages.twoColWide}>
          <Panel title="Top up" subtitle="Add credits from your wallet: one USDC transfer, credited 1:1.">
            <TopUp
              onDone={() => {
                account.reload();
                deposits.reload();
              }}
            />
          </Panel>

          <Panel title="Latest activity" subtitle={<Updated q={account} />} actions={<MiniLink href="/app/activity">All activity</MiniLink>} flush>
            {usage.error ? (
              <div style={{ padding: 16 }}>
                <ErrorNote error={usage.error} onRetry={usage.reload} />
              </div>
            ) : !usage.data ? (
              <div style={{ padding: 16 }}>
                <Skeleton h={80} />
              </div>
            ) : rows.length === 0 ? (
              <div style={{ padding: 16 }}>
                <Empty title="Nothing yet" action={<MiniLink href="/app/playground" solid>Try the playground</MiniLink>}>
                  Top-ups and charges appear here.
                </Empty>
              </div>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>What</th>
                      <th className={ui.num}>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key}>
                        <td className={ui.muted}>{relTime(Math.min(r.at, now - 1000), now)}</td>
                        <td>
                          <span className={ui.cellStack}>
                            {r.what}
                            <span className={ui.cellSub}>{r.detail}</span>
                          </span>
                        </td>
                        <td className={ui.num}>{r.amount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      </section>

      <section className={pages.section}>
        <Panel title="For agents: pay per request" subtitle="No credits needed: an agent can pay each request from its own wallet.">
          <div className={pages.stack}>
            <p className={styles.para}>For one request, send it with no key: the answer is a price, and one USDC transfer pays it. For many, open a payment session from your wallet: deposit once into a payment channel, and each request is paid by a voucher your key signs after it checks the receipt. There is no transaction per request, and closing the channel returns what is left.</p>
            {b?.channel ? (
              <KV
                rows={[
                  ["Channel", <span key="c" className={ui.mono}>{b.channel.address.slice(0, 8)}…</span>],
                  ["Deposit", microUsdc(b.channel.depositMicro)],
                  ["Available", microUsdc(b.channel.availableMicro)],
                  ["Status", b.channel.status],
                ]}
              />
            ) : null}
            <div className={styles.claimRow}>
              <MiniLink href="/docs/x402">Pay one request</MiniLink>
              <MiniLink href="/docs/sessions">Payment sessions</MiniLink>
              <MiniLink href="/app/agents">Set up an agent</MiniLink>
            </div>
          </div>
        </Panel>
      </section>
    </>
  );
}
