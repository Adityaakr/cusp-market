"use client";

/**
 * One provider's trust page (/app/providers/[id], market research S7): the record header, Verified and
 * Self-reported columns, the blocks it sold with their delivery, recent signed receipts and missed deliveries.
 * Nothing here is a number the data source did not give; empty evidence reads "No data yet".
 */
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { addr, dateTime, month, pct, tokens, usd } from "@/lib/cusp/format";
import { modelInfo } from "@/lib/cusp/models";
import { displayScore, trustProfile, type TrustFact } from "@/lib/cusp/trust";
import { useCusp, useCuspQuery } from "../cusp";
import { BlockStatusTag, Empty, MiniLink, Note, PageHeader, Panel, Rise, Skeleton, Stat, StatGrid, cx, ui } from "../ui";
import pages from "../pages.module.css";
import { ScoreFormula, localScore, scoreParts } from "./ProvidersView";
import { SourceTag } from "./Source";
import styles from "./Providers.module.css";

const fmtDate = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function ProviderLoading() {
  return (
    <div className={pages.section}>
      <Skeleton h={320} />
    </div>
  );
}

export function ProviderTrustView({ id }: { id: string }) {
  const { client } = useCusp();
  const provider = useCuspQuery((c) => c.getProvider(id), [id]);
  const blocks = useCuspQuery((c) => c.listBlocks({ providerId: id }), [id]);
  const receipts = useCuspQuery((c) => c.listReceipts({ providerId: id, limit: 12 }), [id]);
  const mode = client?.mode ?? "local";

  if (provider.loading && !provider.data) return <ProviderLoading />;
  const p = provider.data;
  if (!p) {
    return (
      <Empty title="No provider at this address" action={<MiniLink href="/app/providers">All providers</MiniLink>}>
        It may be on another network, or the address is wrong.
      </Empty>
    );
  }

  const score = displayScore(p, localScore(p));
  const parts = scoreParts(p);
  const trust = trustProfile(p, mode);
  const fact = (k: string) => trust.verified.find((f) => f.key === k)!;
  const sold = (blocks.data ?? []).filter((b) => b.sold > 0).sort((a, b) => b.deliveryMonth.localeCompare(a.deliveryMonth));

  return (
    <>
      <PageHeader
        eyebrow="provider"
        title={p.name}
        description={
          <>
            Registered {fmtDate(p.registeredAt)}; its record starts {fmtDate(p.record.loggingSince)} and cannot be backdated.{" "}
            {mode === "local" ? "This is a fictional provider in the browser demo; its numbers are simulated." : null}
          </>
        }
        tag={
          <Badge variant="outline" mono>
            {addr(p.id, 6)}
          </Badge>
        }
        actions={<MiniLink href="/app/providers">All providers</MiniLink>}
      />

      <StatGrid cols={4}>
        <Stat label="CUSP Score" value={score == null ? "Unrated" : score.toFixed(1)} hint={score == null ? "not enough record yet" : "computed by the program from the record"} />
        <Stat label="Delivered" value={fact("delivered").hasData ? pct(p.record.deliveredShare) : "No data yet"} hint={fact("delivered").hasData ? "of tokens owed" : "no delivery owed yet"} />
        <Stat label="Bond" value={usd(p.bond)} hint={`${usd(p.bondLocked)} locked against live blocks`} />
        <Stat label="Missed deliveries" value={String(p.record.slashEvents.length)} hint={p.record.slashEvents.length ? "each refunded with a bond penalty" : "none settled"} />
      </StatGrid>

      <div className={pages.section}>
        <Panel
          title="How the Score adds up"
          subtitle={score == null ? "Unrated until the program has enough record. The parts below are what the record shows so far." : "Each part is points out of its weight, from the record below."}
        >
          <ScoreFormula />
          <ul className={styles.parts}>
            {parts.map((x) => (
              <li key={x.key} className={styles.partRow}>
                <span className={styles.partLabel}>
                  <i className={styles[`part_${x.key}`]} />
                  {x.label}
                </span>
                <span className={styles.partBasis}>{x.basis}</span>
                <span className={styles.partTrack} aria-hidden="true">
                  <i className={styles[`part_${x.key}`]} style={{ width: `${(x.points / x.weight) * 100}%` }} />
                </span>
                <span className={styles.partPoints}>
                  {x.points.toFixed(1)}
                  <small> / {x.weight}</small>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className={cx(pages.section, styles.trustGrid)}>
        <Rise>
          <Panel title="Verified" subtitle="Counted by the CUSP program from money it moved, or measured by the CUSP attestor and written on chain with a hash of its log." flush>
            <FactList facts={trust.verified} />
          </Panel>
        </Rise>
        <Rise i={1}>
          <Panel title="Self-reported" subtitle="What the provider declares. CUSP does not check these yet, so treat them as the provider's word." flush>
            <FactList facts={trust.selfReported} />
          </Panel>
        </Rise>
      </div>

      {trust.open.length > 0 ? (
        <div className={pages.section}>
          <Rise>
            <Panel title="Open reputation · Solana Agent Registry" subtitle="On chain, but written by anyone who reviews the agent. CUSP's own attestations are under Verified; this is the rest." flush>
              <FactList facts={trust.open} />
            </Panel>
          </Rise>
        </div>
      ) : null}

      <div className={pages.section}>
        <Rise>
          <Panel title="Blocks sold" subtitle="Each block's delivery so far. Open one for its terms, auction and receipts." flush>
            {!blocks.data ? (
              <div style={{ padding: 24 }}>
                <Skeleton h={120} />
              </div>
            ) : sold.length === 0 ? (
              <div style={{ padding: 24 }}>
                <Note>No block from this provider has sold yet.</Note>
              </div>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>Block</th>
                      <th className={ui.hidePhone}>Month</th>
                      <th className={cx(ui.num, ui.hidePhone)}>Sold</th>
                      <th className={ui.num}>Delivered</th>
                      <th className={cx(ui.num, ui.hidePhone)}>Floor</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sold.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <Link href={`/app/blocks/${b.id}`} className={ui.strong}>
                            <span className={pages.dot} style={{ background: modelInfo(b.model).color, marginRight: 8 }} />
                            {b.mint}
                          </Link>
                          <span className={ui.cellSub} style={{ display: "block" }}>
                            {b.model}
                          </span>
                        </td>
                        <td className={ui.hidePhone}>{month(b.deliveryMonth)}</td>
                        <td className={cx(ui.num, ui.hidePhone)}>{tokens(b.sold)}</td>
                        <td className={ui.num}>{b.sold ? pct(b.delivered / b.sold) : "—"}</td>
                        <td className={cx(ui.num, ui.hidePhone)}>{b.minTpm.toLocaleString("en-US")} tok/min</td>
                        <td>
                          <BlockStatusTag status={b.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </Rise>
      </div>

      <div className={cx(pages.section, styles.trustGrid)}>
        <Rise>
          <Panel title="Recent receipts" subtitle="Requests this provider served. Each receipt is signed and its voucher settles on chain." flush>
            {!receipts.data ? (
              <div style={{ padding: 24 }}>
                <Skeleton h={100} />
              </div>
            ) : receipts.data.length === 0 ? (
              <div style={{ padding: 24 }}>
                <Note>No receipts yet.</Note>
              </div>
            ) : (
              <ul className={styles.receipts}>
                {receipts.data.map((r) => (
                  <li key={r.id}>
                    <span className={ui.mono}>{r.model}</span>
                    <span className={ui.muted}>
                      {r.totalTokens.toLocaleString("en-US")} tokens · {r.latencyMs} ms · {dateTime(r.at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </Rise>
        <Rise i={1}>
          <Panel title="Missed deliveries" subtitle="Settled misses: buyers were refunded from escrow and paid a penalty from the bond." flush>
            {p.record.slashEvents.length === 0 ? (
              <div style={{ padding: 24 }}>
                <Note>No missed delivery has settled.</Note>
              </div>
            ) : (
              <ul className={styles.receipts}>
                {p.record.slashEvents.map((s) => (
                  <li key={s.blockId + s.at}>
                    <span className={ui.mono}>{tokens(s.undeliveredTokens)} missed</span>
                    <span className={ui.muted}>
                      {usd(s.refund)} refunded + {usd(s.penalty)} penalty · {dateTime(s.at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </Rise>
      </div>
    </>
  );
}

function FactList({ facts }: { facts: TrustFact[] }) {
  return (
    <dl className={styles.facts}>
      {facts.map((f) => (
        <div key={f.key} className={styles.fact}>
          <dt className={styles.factLabel}>
            {f.label}
            <SourceTag source={f.source} compact />
          </dt>
          <dd className={cx(styles.factValue, !f.hasData && styles.factEmpty)}>{f.value}</dd>
          <dd className={styles.factBasis}>{f.basis}</dd>
        </div>
      ))}
    </dl>
  );
}

