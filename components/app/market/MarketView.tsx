"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import type { Activity, Block, Provider } from "@/lib/cusp";
import { countdown, month, pct, price, relTime, tokens, usdCompact } from "@/lib/cusp/format";
import { modelInfo } from "@/lib/cusp/models";
import { ymOf } from "@/lib/cusp/seed";
import { useCuspQuery, useNow } from "../cusp";
import { BlockStatusTag, Empty, Meter, PageHeader, Panel, SectionHead, Segmented, Skeleton, Stat, StatGrid, cx, ui } from "../ui";
import { CurveChart } from "./CurveChart";
import { Lifecycle } from "./Lifecycle";
import styles from "./Market.module.css";

type Sort = "closing" | "reserve" | "size" | "delivery";

const SORTS: { value: Sort; label: string }[] = [
  { value: "closing", label: "Closing soonest" },
  { value: "reserve", label: "Lowest reserve" },
  { value: "size", label: "Largest" },
  { value: "delivery", label: "Earliest delivery" },
];

function sortBlocks(blocks: Block[], by: Sort, now: number): Block[] {
  const closes = (b: Block) => (b.status === "commit" ? b.commitEndsAt : b.revealEndsAt) - now;
  const key: Record<Sort, (a: Block, b: Block) => number> = {
    closing: (a, b) => closes(a) - closes(b),
    reserve: (a, b) => a.reservePrice - b.reservePrice || closes(a) - closes(b),
    size: (a, b) => b.quantity - a.quantity || closes(a) - closes(b),
    delivery: (a, b) => a.deliveryMonth.localeCompare(b.deliveryMonth) || closes(a) - closes(b),
  };
  return [...blocks].sort(key[by]);
}

export function MarketView() {
  const now = useNow(1000);
  const [sort, setSort] = useState<Sort>("closing");
  const stats = useCuspQuery((c) => c.getMarketStats(), []);
  const curve = useCuspQuery((c) => c.getCurve(), []);
  const open = useCuspQuery((c) => c.listBlocks({ status: ["commit", "reveal"] }), []);
  const live = useCuspQuery((c) => c.listBlocks({ status: ["delivering"] }), []);
  const providers = useCuspQuery((c) => c.listProviders(), []);
  const activity = useCuspQuery((c) => c.listActivity(14), []);
  const asks = useCuspQuery((c) => c.listAsks(), []);
  const s = stats.data;
  const providerById = new Map((providers.data ?? []).map((p) => [p.id, p]));

  const openSorted = sortBlocks(open.data ?? [], sort, now);
  const liveSorted = (live.data ?? []).sort((a, b) => a.windowStartsAt - b.windowStartsAt || b.ledger.proceeds - a.ledger.proceeds);

  return (
    <>
      <PageHeader
        eyebrow="market"
        title="Reserve inference capacity, backed by a bond."
        description="Providers sell a month of a model's tokens with a throughput floor. One sealed auction sets one price for every winner. Redeem through the gateway; a missed delivery is refunded from escrow plus a penalty from the provider's bond."
        actions={
          <>
            <Link className={styles.headerLink} href="/app/provider">
              List a block
            </Link>
            <Link className={cx(styles.headerLink, styles.headerLinkSolid)} href="#auctions">
              See open auctions
            </Link>
          </>
        }
      />

      <StatGrid cols={6}>
        <Stat label="Open auctions" value={s?.openAuctions} format={(n) => Math.round(n).toString()} hint={s ? `${s.liveBlocks} blocks delivering` : undefined} />
        <Stat label="Primary volume" value={s?.primaryVolume} format={usdCompact} hint="cleared in auctions" />
        <Stat label="Resale volume" value={s?.resaleVolume} format={usdCompact} hint="claims traded" />
        <Stat label="Delivered" value={s?.tokensDelivered} format={(n) => tokens(Math.round(n))} hint={s ? `of ${tokens(s.tokensSold)} sold` : undefined} />
        <Stat label="In escrow" value={s?.escrowHeld} format={usdCompact} hint="released per receipt" />
        <Stat label="Bonds posted" value={providers.data ? providers.data.reduce((a, p) => a + p.bond, 0) : undefined} format={usdCompact} hint="pay buyers on a miss" />
      </StatGrid>

      <SectionHead
        id="auctions"
        title="Open auctions"
        aside="Bids stay sealed until bidding closes. Every winner pays the same clearing price."
        actions={<Segmented label="Sort auctions" options={SORTS} value={sort} onChange={setSort} />}
      />
      {open.loading && !open.data ? (
        <div className={styles.list}>
          {[0, 1, 2].map((i) => (
            <div key={i} className={styles.rowSkeleton}>
              <Skeleton h={18} w="40%" />
            </div>
          ))}
        </div>
      ) : openSorted.length === 0 ? (
        <Panel>
          <Empty title="No open auctions right now" action={<Link href="/app/provider">List a block as a provider</Link>}>
            Providers list blocks from the provider console. Delivering blocks below still trade on the resale board.
          </Empty>
        </Panel>
      ) : (
        <div className={styles.list} role="list">
          <div className={styles.listHead} aria-hidden="true">
            <span>Block</span>
            <span>Delivery</span>
            <span className={styles.r}>Size</span>
            <span className={styles.r}>Reserve / 1M</span>
            <span>Auction</span>
            <span className={styles.r}>Closes</span>
            <span />
          </div>
          {openSorted.map((b) => (
            <AuctionRow key={b.id} block={b} provider={providerById.get(b.providerId)} now={now} />
          ))}
          <p className={styles.listFoot}>
            Looking for another model or month? <Link href="/app/models" className={ui.linkish}>Compare every model</Link> or check{" "}
            <Link href="/app/resale" className={ui.linkish}>claims on resale</Link>.
          </p>
        </div>
      )}

      <div className={styles.curveRow}>
        <Panel
          className={styles.curveCell}
          title={
            <>
              CUSP Curve <Badge variant="outline" mono>forward price</Badge>
            </>
          }
          subtitle={`Volume-weighted clearing price per 1M tokens by delivery month, from prepaid trades.${curve.data?.some((p) => p.spot != null) ? " Dashed: providers' own spot price." : ""}`}
        >
          {curve.data ? <CurveChart points={curve.data} currentMonth={ymOf(now)} /> : <Skeleton h={420} />}
        </Panel>
        <div className={styles.lifeCell}>
          <Lifecycle />
        </div>
      </div>

      <div className={styles.split}>
        <Panel className={styles.splitMain} title="Delivering" subtitle="Cleared blocks. Escrow releases to the provider as delivery receipts arrive." flush>
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead>
                <tr>
                  <th>Claim</th>
                  <th className={ui.num}>Clearing</th>
                  <th className={cx(ui.num, ui.hidePhone)}>Best offer</th>
                  <th>Delivered</th>
                  <th className={ui.hidePhone}>Window</th>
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
                      Nothing delivering yet. Blocks start delivering in the month after their auction clears.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel className={styles.splitSide} title="Activity" subtitle="Live from the market." bodyClassName={styles.feedBody}>
          <ActivityFeed items={activity.data} now={now} />
        </Panel>
      </div>
    </>
  );
}

/** The two auction phases on one track: sealed bidding, then reveal, with a "now" tick. */
function PhaseBar({ block: b, now }: { block: Block; now: number }) {
  const from = b.createdAt;
  const to = b.revealEndsAt;
  const span = Math.max(1, to - from);
  const split = ((b.commitEndsAt - from) / span) * 100;
  const at = Math.min(100, Math.max(0, ((now - from) / span) * 100));
  const label = `Bidding ${b.status === "commit" ? "open" : "closed"}; reveal ${b.status === "reveal" ? "open" : "next"}`;
  return (
    <span className={styles.phaseBar} role="img" aria-label={label}>
      <span className={cx(styles.phaseSeg, styles.phaseCommit, b.status !== "commit" && styles.phaseDone)} style={{ width: `${split}%` }} />
      <span className={cx(styles.phaseSeg, styles.phaseReveal)} style={{ left: `${split}%`, width: `${100 - split}%` }} />
      <span className={styles.phaseNow} style={{ left: `${at}%` }} />
    </span>
  );
}

function AuctionRow({ block: b, provider, now }: { block: Block; provider?: Provider; now: number }) {
  const inCommit = b.status === "commit";
  const end = inCommit ? b.commitEndsAt : b.revealEndsAt;
  const soon = end - now < 10 * 60_000;
  const info = modelInfo(b.model);
  return (
    <Link href={`/app/blocks/${b.id}`} className={styles.row} role="listitem">
      <span className={styles.cellBlock}>
        <span className={styles.modelDot} style={{ background: info.color }} aria-hidden="true" />
        <span className={styles.cellStack}>
          <span className={styles.rowTitle}>{b.model}</span>
          <span className={styles.rowSub}>
            {provider?.name ?? "—"} · <span className={styles.mint}>{b.mint}</span>
          </span>
        </span>
      </span>
      <span className={styles.cellDelivery}>
        <span className={styles.mLabel}>Delivery</span>
        {month(b.deliveryMonth)}
      </span>
      <span className={cx(styles.cellNum, styles.r)}>
        <span className={styles.mLabel}>Size</span>
        {tokens(b.quantity)}
      </span>
      <span className={cx(styles.cellNum, styles.r)}>
        <span className={styles.mLabel}>Reserve / 1M</span>
        <span className={styles.cellStackR}>
          <span>{price(b.reservePrice)}</span>
          {b.spotPrice != null ? <span className={styles.rowSub}>spot {price(b.spotPrice)}</span> : null}
        </span>
      </span>
      <span className={styles.cellPhase}>
        <span className={styles.phaseTop}>
          <BlockStatusTag status={b.status} />
          <span className={styles.rowSub}>{b.bidCount} {b.bidCount === 1 ? "bid" : "bids"}</span>
        </span>
        <PhaseBar block={b} now={now} />
      </span>
      <span className={cx(styles.cellNum, styles.r, styles.cellCloses, soon && styles.soon)}>
        <span className={styles.mLabel}>{inCommit ? "Bidding closes" : "Reveal closes"}</span>
        {countdown(end, now)}
      </span>
      <span className={styles.cellCta}>
        {inCommit ? "Bid" : "Reveal"} <span aria-hidden="true">→</span>
      </span>
    </Link>
  );
}

function LiveRow({ block: b, provider, bestAsk, now }: { block: Block; provider?: Provider; bestAsk?: number; now: number }) {
  const router = useRouter();
  const upcoming = now < b.windowStartsAt;
  return (
    <tr className={ui.rowLink} onClick={() => router.push(`/app/blocks/${b.id}`)}>
      <td className={styles.claimCell}>
        <div className={ui.cellStack}>
          <Link href={`/app/blocks/${b.id}`} className={cx(ui.mono, ui.strong)} onClick={(e) => e.stopPropagation()}>
            {b.mint}
          </Link>
          <span className={ui.cellSub}>
            {b.model}
            {provider ? ` · ${provider.name}` : ""}
          </span>
        </div>
      </td>
      <td className={ui.num}>
        <div className={ui.cellStack}>
          <span>{price(b.clearingPrice)}</span>
          <span className={ui.cellSub}>reserve {price(b.reservePrice)}</span>
        </div>
      </td>
      <td className={cx(ui.num, ui.hidePhone)}>{bestAsk ? price(bestAsk) : <span className={ui.muted}>—</span>}</td>
      <td>
        <div className={ui.cellStack}>
          <div className={styles.deliveredCell}>
            <Meter value={b.delivered} max={b.sold} tone="blue" label="Delivered" />
            <span className={cx(ui.mono, ui.muted)}>{pct(b.sold ? b.delivered / b.sold : 0, 0)}</span>
          </div>
          <span className={ui.cellSub}>of {tokens(b.sold)} sold</span>
        </div>
      </td>
      <td className={ui.hidePhone}>
        {/* Two short lines, so the column never outgrows the panel. */}
        <div className={ui.cellStack}>
          <span>{month(b.deliveryMonth)}</span>
          <span className={ui.cellSub}>{upcoming ? `opens ${relTime(b.windowStartsAt, now)}` : `ends ${relTime(b.windowEndsAt, now)}`}</span>
        </div>
      </td>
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
