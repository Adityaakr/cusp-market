"use client";

/**
 * Public network ledger (/app/network, market research S11): where buyers' USDC sits and where it went, summed
 * from the per-block counters the program keeps, with every on-chain event linked to its transaction.
 */
import Link from "next/link";
import { motion } from "motion/react";
import { Badge } from "@/components/ui/Badge";
import { SOLANA_RPC_URL } from "@/lib/cusp";
import { month, relTime, usd, usdCompact } from "@/lib/cusp/format";
import { explorerTxUrl, flowsByMonth, networkLedger, type MonthFlow } from "@/lib/cusp/network";
import { useState } from "react";
import { useCusp, useCuspQuery, useNow } from "../cusp";
import { MiniButton, Note, PageHeader, Panel, Rise, Skeleton, Stat, StatGrid, cx, ui } from "../ui";

const LEDGER_ROWS = 15;
import pages from "../pages.module.css";
import styles from "./Network.module.css";

export function NetworkView() {
  const { client } = useCusp();
  const now = useNow(10_000);
  const [showAll, setShowAll] = useState(false);
  const stats = useCuspQuery((c) => c.getMarketStats(), []);
  const blocks = useCuspQuery((c) => c.listBlocks(), []);
  const providers = useCuspQuery((c) => c.listProviders(), []);
  const usage = useCuspQuery((c) => c.listModelUsage(), []);
  const activity = useCuspQuery((c) => c.listActivity(40), []);
  const chain = client?.mode === "chain";
  const ready = stats.data && blocks.data && providers.data && usage.data;
  const l = ready ? networkLedger({ blocks: blocks.data!, providers: providers.data!, usage: usage.data!, stats: stats.data! }) : null;
  const flows = blocks.data ? flowsByMonth(blocks.data) : [];

  return (
    <>
      <PageHeader
        eyebrow="network"
        title="Where every dollar is"
        description={
          chain
            ? "USDC in escrow, paid to providers, refunded to buyers and taken from bonds, summed from the counters the CUSP program keeps on each block. Every event below links to its transaction."
            : "USDC in escrow, paid to providers, refunded to buyers and taken from bonds. In the browser demo these are simulated; run the app on chain to see the program's own counters and transactions."
        }
        tag={
          <Badge variant="outline" mono>
            {chain ? SOLANA_RPC_URL.replace(/^https?:\/\//, "") : "browser demo"}
          </Badge>
        }
      />

      <StatGrid cols={6}>
        <Stat label="In escrow now" value={l?.inEscrow} format={usdCompact} hint="buyers' USDC, released per delivery" />
        <Stat label="Advances paid" value={l?.advancesPaid} format={usdCompact} hint="to providers at clearing" />
        <Stat label="Released on delivery" value={l?.escrowReleased} format={usdCompact} hint="to providers per settled receipt" />
        <Stat label="Refunded to buyers" value={l?.refunds} format={usdCompact} hint={l ? `${l.blocksWithMiss} of ${l.blocksSettled} settled blocks had a miss` : undefined} />
        <Stat label="Bond penalties" value={l?.bondPenalties} format={usdCompact} hint="paid to buyers from bonds" />
        <Stat
          label="Developer royalties"
          value={l ? (l.royalties == null ? "Not tracked" : l.royalties) : undefined}
          format={usdCompact}
          hint={l?.royalties == null ? "the demo has no royalty ledger" : "paid to model developers"}
        />
      </StatGrid>

      <div className={cx(pages.section, styles.grid)}>
        <Rise>
          <Panel title="USDC by delivery month" subtitle="What providers received for each month's blocks, and what buyers got back on misses." flush>
            {!blocks.data ? (
              <div style={{ padding: 24 }}>
                <Skeleton h={200} />
              </div>
            ) : flows.length === 0 ? (
              <div style={{ padding: 24 }}>
                <Note>No block has sold yet.</Note>
              </div>
            ) : (
              <FlowChart flows={flows} />
            )}
          </Panel>
        </Rise>
        <Rise i={1}>
          <Panel title="Totals" subtitle="Sums over every block and provider on this network.">
            {l ? (
              <dl className={styles.totals}>
                <Row k="Primary sales" v={usd(l.primarySales)} />
                <Row k="Protocol fees" v={usd(l.fees)} />
                <Row k="Bonds posted" v={usd(l.bondsPosted)} />
                <Row k="Bonds locked against live blocks" v={usd(l.bondsLocked)} />
                <Row k="Blocks settled" v={String(l.blocksSettled)} />
              </dl>
            ) : (
              <Skeleton h={160} />
            )}
          </Panel>
        </Rise>
      </div>

      <div className={pages.section}>
        <Rise>
          <Panel
            title="Ledger"
            subtitle={chain ? "The program's events, newest first. Each links to its transaction on Solana Explorer, read from this network's RPC." : "The demo's events, newest first. Nothing here is a transaction."}
            flush
          >
            {!activity.data ? (
              <div style={{ padding: 24 }}>
                <Skeleton h={200} />
              </div>
            ) : activity.data.length === 0 ? (
              <div style={{ padding: 24 }}>
                <Note>No events yet.</Note>
              </div>
            ) : (
              <ul className={styles.ledger}>
                {activity.data.slice(0, showAll ? undefined : LEDGER_ROWS).map((a) => (
                  <li key={a.id}>
                    <span className={cx(styles.kind, styles[`kind_${a.kind}`])}>{a.kind.replace("-", " ")}</span>
                    <span className={styles.text}>
                      {a.blockId ? (
                        <Link href={`/app/blocks/${a.blockId}`} className={ui.linkish}>
                          {a.text}
                        </Link>
                      ) : (
                        a.text
                      )}
                    </span>
                    <span className={styles.when}>
                      {relTime(a.at, now)}
                      {a.signature ? (
                        <a className={styles.tx} href={explorerTxUrl(a.signature, SOLANA_RPC_URL)} target="_blank" rel="noreferrer">
                          tx {a.signature.slice(0, 6)}…
                        </a>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {activity.data && activity.data.length > LEDGER_ROWS ? (
              <div className={styles.more}>
                <MiniButton onClick={() => setShowAll((v) => !v)}>{showAll ? "Show the latest 15" : `Show all ${activity.data.length} events`}</MiniButton>
              </div>
            ) : null}
          </Panel>
        </Rise>
      </div>

      <div className={pages.section}>
        <Note>
          Planned with spot payments: daily payables to each provider against what settled, and each hour&apos;s receipt root anchored on chain. They appear here when that rail ships.
        </Note>
      </div>
    </>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className={styles.totalRow}>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

function FlowChart({ flows }: { flows: MonthFlow[] }) {
  const max = Math.max(...flows.map((f) => f.advances + f.released + f.refunds), 1);
  return (
    <div className={styles.chart}>
      <div className={styles.legend}>
        <span>
          <i className={styles.swAdv} /> advances
        </span>
        <span>
          <i className={styles.swRel} /> released on delivery
        </span>
        <span>
          <i className={styles.swRef} /> refunded
        </span>
      </div>
      <div className={styles.bars} role="list">
        {flows.map((f, i) => {
          const total = f.advances + f.released + f.refunds;
          return (
            <div key={f.month} className={styles.barCol} role="listitem" aria-label={`${month(f.month)}: ${usd(f.advances)} advances, ${usd(f.released)} released, ${usd(f.refunds)} refunded`}>
              <span className={styles.barValue}>{usdCompact(total)}</span>
              <motion.div
                className={styles.bar}
                initial={{ height: 0 }}
                animate={{ height: `${(total / max) * 100}%` }}
                transition={{ duration: 0.5, ease: [0.23, 1, 0.32, 1], delay: i * 0.03 }}
              >
                <span className={styles.segRef} style={{ flexGrow: f.refunds }} />
                <span className={styles.segRel} style={{ flexGrow: f.released }} />
                <span className={styles.segAdv} style={{ flexGrow: f.advances }} />
              </motion.div>
              <span className={styles.barLabel}>{month(f.month).replace(" 20", " ’")}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
