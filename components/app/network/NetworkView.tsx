"use client";

/**
 * Network: traffic over the last day, who is serving, and the on-chain side (receipt anchors, channel settlements,
 * totals). On a live gateway that does not publish the ledger yet, the page says so rather than show sample rows.
 */
import Link from "next/link";
import { explorerUrl } from "@/lib/cusp/config";
import { anchorPeriod, dateTime, hexShort, microUsdc, num, tokens } from "@/lib/cusp/format";
import { useApi, useQuery } from "../api";
import { Empty, ErrorNote, MiniLink, PageHeader, Panel, Skeleton, SourceTag, Stat, StatGrid, ui } from "../ui";
import pages from "../pages.module.css";

const explorerTx = (sig: string) => explorerUrl("tx", sig);

export function NetworkView() {
  const { api } = useApi();
  const stats = useQuery((a) => a.networkStats(), [], { refreshMs: 30_000 });
  const ledger = useQuery((a) => a.networkLedger(), [], { refreshMs: 60_000 });
  const live = api.source === "live";
  const s = stats.data;
  const l = ledger.data;
  const ledgerMissing = live && ledger.source === "sample";
  // Tokens served count answered requests only, as on the home page and Overview; older gateways: all requests.
  const served = s ? (s.last_24h.tokens_served ?? (s.last_24h.prompt_tokens != null && s.last_24h.completion_tokens != null ? s.last_24h.prompt_tokens + s.last_24h.completion_tokens : null)) : null;
  const chain = s?.providers?.registered_on_chain;

  return (
    <>
      <PageHeader
        eyebrow="network"
        title="Network"
        tag={<SourceTag source={stats.source} />}
        description="What the network did in the last day, who is serving it, and what was written on chain: hourly receipt anchors and payment-channel settlements."
        actions={
          <>
            <MiniLink href="/app/leaderboard">Leaderboard</MiniLink>
            <MiniLink href="/stats">Stats</MiniLink>
            <MiniLink href="/app/status">Status</MiniLink>
          </>
        }
      />

      <section className={pages.section}>
        {stats.error ? (
          <ErrorNote error={stats.error} onRetry={stats.reload} />
        ) : (
          <StatGrid cols={4}>
            <Stat label="Requests served, 24h" value={s ? (s.last_24h.ok == null ? "—" : num(s.last_24h.ok)) : null} hint={s ? `${num(s.last_24h.requests)} received${s.all_time?.ok != null ? `, ${num(s.all_time.ok)} served all time` : ""}` : undefined} />
            <Stat label="Tokens served, 24h" value={s ? (served == null ? "—" : tokens(served)) : null} hint={s?.all_time?.tokens_served != null ? `${tokens(s.all_time.tokens_served)} all time` : undefined} />
            <Stat label="Billed, 24h" value={s ? (s.last_24h.billed_micro == null ? "—" : microUsdc(s.last_24h.billed_micro)) : null} hint={s?.last_24h.accounts != null ? `${num(s.last_24h.accounts)} paying accounts` : undefined} />
            <Stat
              label="Providers online now"
              value={s ? (s.live.providers == null ? "—" : `${num(s.live.providers)} ${s.live.providers === 1 ? "provider" : "providers"}`) : null}
              hint={s ? `${num(s.live.nodes)} nodes, ${num(s.live.endpoints)} endpoints${chain == null ? "" : `; ${num(chain)} registered on chain`}` : undefined}
            />
          </StatGrid>
        )}
      </section>

      {ledgerMissing ? (
        <section className={pages.section}>
          <Panel title="On chain">
            <Empty title="The gateway does not publish its ledger yet" action={<MiniLink href="/app/status">See status</MiniLink>}>
              Hourly receipt anchors and channel settlements will be listed here, each linked to its transaction, once the gateway serves them. Every receipt already carries its own signatures, which your browser checks.
            </Empty>
          </Panel>
        </section>
      ) : (
        <>
          <section className={pages.section}>
            <StatGrid cols={4}>
              <Stat label="Settled to providers" value={l ? microUsdc(l.totals.settled_micro) : null} />
              <Stat label="To model developers" value={l ? microUsdc(l.totals.dev_vaults_micro) : null} hint="Royalties into developer vaults" />
              <Stat label="CUSP fees" value={l ? microUsdc(l.totals.fees_micro) : null} />
              <Stat label="Open channels" value={l ? num(l.open_channels.leg1 + l.open_channels.leg2) : null} hint={l ? `${num(l.open_channels.leg1)} buyer, ${num(l.open_channels.leg2)} provider` : undefined} />
            </StatGrid>
          </section>
          <section className={pages.section}>
            <div className={pages.twoColWide}>
              <Panel title="Receipt anchors" subtitle="Each hour, a Merkle root of that hour's receipts is posted on chain. A receipt's proof places it under its hour's root. Usage is posted once a day." actions={<SourceTag source={ledger.source} />} flush>
                {ledger.error ? (
                  <div style={{ padding: 16 }}>
                    <ErrorNote error={ledger.error} onRetry={ledger.reload} />
                  </div>
                ) : !l ? (
                  <div style={{ padding: 16 }}>
                    <Skeleton h={80} />
                  </div>
                ) : l.anchors.length === 0 ? (
                  <div style={{ padding: 16 }}>
                    <Empty title="No anchors yet">The first root is posted after the first hour with receipts closes.</Empty>
                  </div>
                ) : (
                  <div className={ui.tableWrap}>
                    <table className={ui.table}>
                      <thead>
                        <tr>
                          <th>Period</th>
                          <th>Kind</th>
                          <th className={ui.num}>Items</th>
                          <th>Root</th>
                          <th>Transaction</th>
                        </tr>
                      </thead>
                      <tbody>
                        {l.anchors.map((a) => (
                          <tr key={`${a.kind}-${a.epoch}`}>
                            <td className={ui.muted}>{anchorPeriod(a.kind, a.epoch)}</td>
                            <td>{a.kind}</td>
                            <td className={ui.num}>{num(a.count)}</td>
                            <td className={ui.mono}>{hexShort(a.root)}</td>
                            <td>
                              <a className={ui.linkish} href={explorerTx(a.signature)} target="_blank" rel="noreferrer">
                                {a.signature.slice(0, 8)}… ↗
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
              <Panel title="Settlements" subtitle="Channels close out in batches: buyers' vouchers (leg 1) and providers' earnings (leg 2)." flush>
                {!l ? (
                  <div style={{ padding: 16 }}>
                    <Skeleton h={80} />
                  </div>
                ) : l.settlements.length === 0 ? (
                  <div style={{ padding: 16 }}>
                    <Empty title="No settlements yet">They appear once channels settle.</Empty>
                  </div>
                ) : (
                  <div className={ui.tableWrap}>
                    <table className={ui.table}>
                      <thead>
                        <tr>
                          <th>When</th>
                          <th>Leg</th>
                          <th className={ui.num}>Channels</th>
                          <th className={ui.num}>Amount</th>
                          <th>Transaction</th>
                        </tr>
                      </thead>
                      <tbody>
                        {l.settlements.map((t) => (
                          <tr key={t.signature}>
                            <td className={ui.muted}>{dateTime(t.at)}</td>
                            <td>{t.leg === 1 ? "buyers" : "providers"}</td>
                            <td className={ui.num}>{num(t.channels)}</td>
                            <td className={ui.num}>{microUsdc(t.amount_micro)}</td>
                            <td>
                              <a className={ui.linkish} href={explorerTx(t.signature)} target="_blank" rel="noreferrer">
                                {t.signature.slice(0, 8)}… ↗
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </div>
          </section>
        </>
      )}
      <p className={pages.fine}>
        Provider-level figures are on the <Link className={ui.linkish} href="/app/leaderboard">leaderboard</Link>.
      </p>
    </>
  );
}
