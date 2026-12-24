"use client";

/** Credits: what is left, what is held for requests in flight, what was spent, and the latest charges. */
import Link from "next/link";
import { canClaim } from "@/lib/cusp/credits";
import { microUsdc, relTime, tokens } from "@/lib/cusp/format";
import { useApi, useNow, useQuery } from "../api";
import { SignInGate } from "../SignInGate";
import { Empty, ErrorNote, KV, MiniLink, PageHeader, Panel, Skeleton, SourceTag, Stat, StatGrid, StatusTag, ui } from "../ui";
import pages from "../pages.module.css";
import styles from "./Account.module.css";
import { ClaimCredits } from "./ClaimCredits";

export function CreditsView() {
  const { api } = useApi();
  return (
    <>
      <PageHeader
        eyebrow="developer"
        title="Credits"
        tag={<SourceTag source={api.source} />}
        description="Every request is billed per token at the provider's posted price, plus 3% for CUSP's fee and the model developer's share. The worst case is held while a request runs, and the actual cost is charged when it ends."
        actions={<MiniLink href="/app/activity">See every request</MiniLink>}
      />
      <SignInGate title="Sign in to see your credits" body="Sign in with your wallet and claim free credits to start.">
        <CreditsBody />
      </SignInGate>
    </>
  );
}

function CreditsBody() {
  const { session } = useApi();
  const account = useQuery((a) => a.account(session?.token ?? null), [session?.token], { refreshMs: 20_000 });
  const usage = useQuery((a) => a.usage(session?.token ?? null, { limit: 8 }), [session?.token]);
  const now = useNow(30_000);
  const b = account.data?.balance;

  if (account.error) return <ErrorNote error={account.error} onRetry={account.reload} />;
  return (
    <>
      {b && canClaim(b) ? (
        <section className={pages.section}>
          <Panel title="Free credits" subtitle="Test network: claim free credits below.">
            <ClaimCredits />
          </Panel>
        </section>
      ) : null}
      <section className={pages.section}>
        <StatGrid cols={3}>
          <Stat label="Available" value={b ? microUsdc(b.creditsMicro) : null} hint={b?.starterGranted ? "Includes your starter credits" : undefined} />
          <Stat label="Held for requests in flight" value={b ? microUsdc(b.heldMicro) : null} />
          <Stat label="Spent" value={b ? microUsdc(b.spentMicro) : null} />
        </StatGrid>
      </section>

      <section className={pages.section}>
        <div className={pages.twoColWide}>
          <Panel title="Latest charges" actions={<MiniLink href="/app/activity">All activity</MiniLink>} flush>
            {usage.error ? (
              <div style={{ padding: 16 }}>
                <ErrorNote error={usage.error} onRetry={usage.reload} />
              </div>
            ) : !usage.data ? (
              <div style={{ padding: 16 }}>
                <Skeleton h={80} />
              </div>
            ) : usage.data.length === 0 ? (
              <div style={{ padding: 16 }}>
                <Empty title="No requests yet" action={<MiniLink href="/app/playground" solid>Try the playground</MiniLink>}>
                  Charges appear here as soon as you send a request.
                </Empty>
              </div>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Model</th>
                      <th className={ui.num}>Tokens</th>
                      <th className={ui.num}>Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.data.map((u) => (
                      <tr key={u.id}>
                        <td className={ui.muted}>{relTime(u.created_at, now)}</td>
                        <td>
                          <Link className={ui.rowLink} href={`/app/receipts/${u.id}`}>
                            {u.model}
                          </Link>
                        </td>
                        <td className={ui.num}>{u.prompt_tokens == null ? "—" : `${tokens(u.prompt_tokens)} / ${tokens(u.completion_tokens)}`}</td>
                        <td className={ui.num}>{u.status === "ok" ? microUsdc(u.billed_micro) : <StatusTag status="error" label={u.status} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel title="Add credits" subtitle="Pay per request from your own wallet with a payment session.">
            <div className={pages.stack}>
              <p className={styles.para}>Open a payment session from your wallet: deposit once into a payment channel, and each request is paid by a voucher your key signs after it checks the receipt. There is no transaction per request, and closing the channel returns what is left.</p>
              {b?.channel ? (
                <KV
                  rows={[
                    ["Channel", <span key="c" className={ui.mono}>{b.channel.address.slice(0, 8)}…</span>],
                    ["Deposit", microUsdc(b.channel.depositMicro)],
                    ["Available", microUsdc(b.channel.availableMicro)],
                    ["Status", b.channel.status],
                  ]}
                />
              ) : (
                <p className={pages.fine}>The CUSP SDK and the agent tools open the session for you. Free credits above cover trying things out.</p>
              )}
              <div className={styles.claimRow}>
                <MiniLink href="/docs/payments" solid>
                  How payment sessions work
                </MiniLink>
                <MiniLink href="/app/agents">Set up an agent</MiniLink>
              </div>
            </div>
          </Panel>
        </div>
      </section>
    </>
  );
}
