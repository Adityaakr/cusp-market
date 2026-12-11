"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import type { Activity, Block, Provider } from "@/lib/cusp";
import { countdown, month, pct, price, relTime, tokens, usdCompact } from "@/lib/cusp/format";
import { discount } from "@/lib/cusp/math";
import { modelInfo } from "@/lib/cusp/models";
import { ymOf } from "@/lib/cusp/seed";
import { useCuspQuery, useNow } from "../cusp";
import { BlockStatusTag, Empty, Meter, PageHeader, Panel, Rise, Skeleton, Stat, StatGrid, cx, ui } from "../ui";
import { CurveChart } from "./CurveChart";
import { Lifecycle } from "./Lifecycle";
import styles from "./Market.module.css";

export function MarketView() {
  const now = useNow(1000);
  const stats = useCuspQuery((c) => c.getMarketStats(), []);
  const curve = useCuspQuery((c) => c.getCurve(), []);
  const open = useCuspQuery((c) => c.listBlocks({ status: ["commit", "reveal"] }), []);
  const live = useCuspQuery((c) => c.listBlocks({ status: ["delivering"] }), []);
  const providers = useCuspQuery((c) => c.listProviders(), []);
  const activity = useCuspQuery((c) => c.listActivity(14), []);
  const asks = useCuspQuery((c) => c.listAsks(), []);
  const s = stats.data;
  const providerById = new Map((providers.data ?? []).map((p) => [p.id, p]));

  const openSorted = (open.data ?? []).sort((a, b) => a.revealEndsAt - b.revealEndsAt);
  const liveSorted = (live.data ?? []).sort((a, b) => a.windowStartsAt - b.windowStartsAt || b.ledger.proceeds - a.ledger.proceeds);

  return (
    <>
      <PageHeader
        eyebrow="market"
        title="Buy inference forward. Pay one clearing price."
        description="Bonded providers sell blocks of inference in sealed uniform-price auctions. Claims are SPL tokens: redeem them through the gateway, or resell what you will not use before the window closes."
        actions={
          <>
            <Link className={styles.headerLink} href="/app/provider">
              List a block
            </Link>
            <Link className={cx(styles.headerLink, styles.headerLinkSolid)} href="#auctions">
              Open auctions
            </Link>
          </>
        }
      />

      <StatGrid cols={6}>
        <Stat i={0} label="Open auctions" value={s?.openAuctions} format={(n) => Math.round(n).toString()} hint={s ? `${s.liveBlocks} blocks delivering` : undefined} />
        <Stat i={1} label="Primary volume" value={s?.primaryVolume} format={usdCompact} hint="cleared in auctions" />
        <Stat i={2} label="Resale volume" value={s?.resaleVolume} format={usdCompact} hint="claims traded" />
        <Stat i={3} label="Delivered" value={s?.tokensDelivered} format={(n) => tokens(Math.round(n))} hint={s ? `of ${tokens(s.tokensSold)} sold` : undefined} />
        <Stat i={4} label="In escrow" value={s?.escrowHeld} format={usdCompact} hint="released per receipt" />
        {s && s.avgDiscount == null ? (
          <Stat i={5} label="Fees collected" value={s.feesCollected} format={usdCompact} hint="5% primary, 1% resale" />
        ) : (
          <Stat i={5} label="Avg discount" value={s?.avgDiscount ?? undefined} format={(n) => pct(n)} hint="clearing vs spot" />
        )}
      </StatGrid>

      <div className={styles.curveRow}>
        <Rise className={styles.curveCell}>
          <Panel
            title={
              <>
                CUSP Curve <Badge variant="outline" mono>forward price</Badge>
              </>
            }
            subtitle={`Volume-weighted clearing price per 1M tokens by delivery month, built from prepaid trades.${curve.data?.some((p) => p.spot != null) ? " Dashed: providers' own spot price." : ""}`}
          >
            {curve.data ? <CurveChart points={curve.data} currentMonth={ymOf(now)} /> : <Skeleton h={320} />}
          </Panel>
        </Rise>
        <Rise i={1} className={styles.lifeCell}>
          <Lifecycle />
        </Rise>
      </div>

      <section id="auctions" className={styles.block}>
        <div className={styles.blockHead}>
          <h2 className="t-title-28">Open auctions</h2>
          <p className={cx("t-body-14", ui.muted)}>Commit a sealed bid, reveal it when bidding closes, and every winner pays the lowest accepted price.</p>
        </div>
        {open.loading && !open.data ? (
          <div className={styles.cards}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} h={260} />
            ))}
          </div>
        ) : openSorted.length === 0 ? (
          <Panel>
            <Empty title="No open auctions" action={<Link href="/app/provider">List a block as a provider</Link>}>
              Providers list blocks from the provider console.
            </Empty>
          </Panel>
        ) : (
          <div className={styles.cards}>
            {openSorted.map((b, i) => (
              <AuctionCard key={b.id} block={b} provider={providerById.get(b.providerId)} now={now} i={i} />
            ))}
          </div>
        )}
      </section>

      <div className={styles.split}>
        <Rise className={styles.splitMain}>
          <Panel title="Delivering" subtitle="Cleared blocks. Escrow releases to the provider as delivery receipts arrive." flush>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Claim</th>
                    <th>Provider</th>
                    <th className={ui.num}>Clearing</th>
                    <th className={ui.num}>Best offer</th>
                    <th style={{ minWidth: 150 }}>Delivered</th>
                    <th>Window</th>
                  </tr>
                </thead>
                <tbody>
                  {liveSorted.map((b) => (
                    <LiveRow
                      key={b.id}
                      block={b}
                      provider={providerById.get(b.providerId)}
                      bestAsk={(asks.data ?? []).filter((a) => a.blockId === b.id).sort((x, y) => x.price - y.price)[0]?.price}
                      now={now}
                    />
                  ))}
                  {live.data && liveSorted.length === 0 ? (
                    <tr>
                      <td colSpan={6} className={ui.muted}>
                        Nothing delivering yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </Panel>
        </Rise>
        <Rise i={1} className={styles.splitSide}>
          <Panel title="Activity" subtitle="Live from the market." bodyClassName={styles.feedBody}>
            <ActivityFeed items={activity.data} now={now} />
          </Panel>
        </Rise>
      </div>
    </>
  );
}

function AuctionCard({ block: b, provider, now, i }: { block: Block; provider?: Provider; now: number; i: number }) {
  const inCommit = b.status === "commit";
  const end = inCommit ? b.commitEndsAt : b.revealEndsAt;
  const start = inCommit ? b.createdAt : b.commitEndsAt;
  const progress = Math.min(1, Math.max(0, (now - start) / (end - start)));
  const info = modelInfo(b.model);
  return (
    <motion.div
      initial={{ opacity: 0, y: 30 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ type: "spring", duration: 0.8, bounce: 0.1, delay: Math.min(i, 6) * 0.06 }}
    >
      <Link href={`/app/blocks/${b.id}`} className={styles.card}>
        <div className={styles.cardTop}>
          <span className={styles.mint}>{b.mint}</span>
          <BlockStatusTag status={b.status} />
        </div>
        <div className={styles.cardTitle}>
          <span className={styles.modelDot} style={{ background: info.color }} />
          <span className="t-title-20">{b.model}</span>
        </div>
        <p className={cx("t-body-14", ui.muted)}>
          {provider?.name ?? "—"} · delivery {month(b.deliveryMonth)}
        </p>
        <dl className={styles.cardGrid}>
          <div>
            <dt>Block</dt>
            <dd>{tokens(b.quantity)}</dd>
          </div>
          <div>
            <dt>Reserve</dt>
            <dd>{price(b.reservePrice)}</dd>
          </div>
          {b.spotPrice != null ? (
            <div>
              <dt>Spot</dt>
              <dd>{price(b.spotPrice)}</dd>
            </div>
          ) : null}
          <div>
            <dt>Sealed bids</dt>
            <dd>{b.bidCount}</dd>
          </div>
        </dl>
        <div className={styles.phase}>
          <div className={styles.phaseText}>
            <span>{inCommit ? "Bidding closes" : "Reveal closes"}</span>
            <span className={styles.countdown}>{countdown(end, now)}</span>
          </div>
          <Meter value={progress} max={1} tone={inCommit ? "black" : "blue"} label="Phase progress" />
        </div>
        <span className={styles.cardCta}>
          {inCommit ? "Place a sealed bid" : "Reveal your bid"} <span aria-hidden="true">→</span>
        </span>
      </Link>
    </motion.div>
  );
}

function LiveRow({ block: b, provider, bestAsk, now }: { block: Block; provider?: Provider; bestAsk?: number; now: number }) {
  const router = useRouter();
  const upcoming = now < b.windowStartsAt;
  return (
    <tr className={ui.rowLink} onClick={() => router.push(`/app/blocks/${b.id}`)}>
      <td>
        <div className={ui.cellStack}>
          <Link href={`/app/blocks/${b.id}`} className={cx(ui.mono, ui.strong)} onClick={(e) => e.stopPropagation()}>
            {b.mint}
          </Link>
          <span className={ui.cellSub}>
            {b.model} · {tokens(b.sold)}
          </span>
        </div>
      </td>
      <td>{provider?.name ?? "—"}</td>
      <td className={ui.num}>
        <div className={ui.cellStack}>
          <span>{price(b.clearingPrice)}</span>
          <span className={ui.cellSub}>{b.spotPrice ? `−${pct(discount(b.clearingPrice ?? 0, b.spotPrice), 0)} vs spot` : `reserve ${price(b.reservePrice)}`}</span>
        </div>
      </td>
      <td className={ui.num}>{bestAsk ? price(bestAsk) : <span className={ui.muted}>—</span>}</td>
      <td>
        <div className={styles.deliveredCell}>
          <Meter value={b.delivered} max={b.sold} tone="blue" label="Delivered" />
          <span className={cx(ui.mono, ui.muted)}>{pct(b.sold ? b.delivered / b.sold : 0, 0)}</span>
        </div>
      </td>
      <td>{upcoming ? <BlockStatusTag status="delivering" upcoming /> : <span className={ui.muted}>{month(b.deliveryMonth)} · ends {relTime(b.windowEndsAt, now)}</span>}</td>
    </tr>
  );
}

const KIND_TONE: Record<Activity["kind"], string> = {
  register: "violet",
  list: "violet",
  commit: "neutral",
  reveal: "yellow",
  clear: "green",
  redeem: "blue",
  ask: "neutral",
  fill: "green",
  "channel-open": "blue",
  "channel-close": "neutral",
  settle: "neutral",
  slash: "red",
  faucet: "neutral",
};

export function ActivityFeed({ items, now }: { items?: Activity[]; now: number }) {
  if (!items) return <Skeleton h={300} />;
  if (items.length === 0) return <p className={cx("t-body-14", ui.muted)}>Nothing yet.</p>;
  return (
    <ul className={styles.feed}>
      <AnimatePresence initial={false}>
        {items.map((a) => (
          <motion.li
            key={a.id}
            layout
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ type: "spring", duration: 0.6, bounce: 0.1 }}
            className={styles.feedItem}
          >
            <span className={cx(styles.feedKind, styles[`kind-${KIND_TONE[a.kind]}`])}>{a.kind.replace("-", " ")}</span>
            <span className={styles.feedText}>
              {a.blockId ? (
                <Link href={`/app/blocks/${a.blockId}`} className={ui.linkish}>
                  {a.text}
                </Link>
              ) : (
                a.text
              )}
            </span>
            <span className={styles.feedTime}>{relTime(a.at, now)}</span>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}
