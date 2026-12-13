"use client";

import { motion } from "motion/react";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import type { Ask, Bid, Block, Provider } from "@/lib/cusp";
import { bidCommitment, randomHex, utf8 } from "@/lib/cusp/crypto";
import { addr, countdown, dateTime, month, num, pct, price, relTime, tokens, usd } from "@/lib/cusp/format";
import { MILLION, deliveryState, resaleProceeds, round6, saleBreakdown, slashingExposure, valueOf } from "@/lib/cusp/math";
import { modelInfo } from "@/lib/cusp/models";
import { SignInGate } from "../SignInGate";
import { trySign, useAction, useCusp, useCuspQuery, useLocalClient, useNow, useSigner } from "../cusp";
import { loadBidSecret, saveBidSecret } from "../secrets";
import { useWalletModal } from "../wallet/WalletButton";
import {
  ActionButton,
  BidStatusTag,
  BlockStatusTag,
  Chips,
  Consequences,
  Empty,
  Explainer,
  Field,
  Input,
  KV,
  MiniButton,
  Note,
  PageHeader,
  Panel,
  Rise,
  Skeleton,
  Stat,
  StatGrid,
  cx,
  ui,
} from "../ui";
import styles from "./Block.module.css";

export function BlockLoading() {
  return (
    <div className={styles.loading}>
      <Skeleton h={40} w={420} />
      <Skeleton h={120} />
      <Skeleton h={320} />
    </div>
  );
}

export function BlockView({ id }: { id: string }) {
  const now = useNow(1000);
  const block = useCuspQuery((c) => c.getBlock(id), [id]);
  const b = block.data;
  const provider = useCuspQuery((c) => (b ? c.getProvider(b.providerId) : Promise.resolve(null)), [b?.providerId]);
  const bids = useCuspQuery((c) => c.listBids({ blockId: id }), [id]);
  const asks = useCuspQuery((c) => c.listAsks(id), [id]);
  const fills = useCuspQuery((c) => c.listFills(id), [id]);
  const signer = useSigner();

  if (block.loading && !b) return <BlockLoading />;
  if (!b) {
    return (
      <Empty title="Block not found" action={<Link href="/app">Back to the market</Link>}>
        It may belong to a reset local market.
      </Empty>
    );
  }
  const p = provider.data;
  const upcoming = b.status === "delivering" && now < b.windowStartsAt;
  const info = modelInfo(b.model);

  return (
    <>
      <PageHeader
        eyebrow={`block · ${b.mint}`}
        tag={<BlockStatusTag status={b.status} upcoming={upcoming} />}
        title={
          <span className={styles.title}>
            <span className={styles.titleDot} style={{ background: info.color }} />
            {tokens(b.quantity)} of {b.model}
          </span>
        }
        description={
          <span className={styles.facts1}>
            <span>
              Sold by{" "}
              <Link className={ui.linkish} href={`/app/providers/${b.providerId}`}>
                {p?.name ?? "…"}
              </Link>
            </span>
            <span>Delivery {month(b.deliveryMonth)}</span>
            <span>Floor {num(b.minTpm)} tok/min</span>
            <span>Bond {pct(b.bondShare, 0)} of proceeds</span>
          </span>
        }
        actions={
          <Link className={styles.back} href="/app">
            ← Market
          </Link>
        }
      />

      <Timeline block={b} now={now} />

      <div className={styles.facts}>
        <StatGrid cols={4}>
          <Stat label="Block" value={tokens(b.quantity)} hint={`${b.mint} · SPL claim`} />
          <Stat
            label={b.spotPrice != null ? "Reserve / spot" : "Reserve"}
            value={b.spotPrice != null ? `${price(b.reservePrice)} / ${price(b.spotPrice)}` : price(b.reservePrice)}
            hint="per 1M tokens"
          />
          <Stat
            label="Clearing price"
            value={b.clearingPrice != null ? price(b.clearingPrice) : b.status === "unsold" ? "no clear" : "sealed"}
            hint={b.clearingPrice != null ? `${pct(b.clearingPrice / b.reservePrice - 1)} over reserve` : `${b.bidCount} sealed bids`}
          />
          <Stat
            label="Delivered"
            value={b.sold ? pct(b.delivered / b.sold) : "—"}
            hint={b.sold ? `${tokens(b.delivered)} of ${tokens(b.sold)} sold` : "after clearing"}
          />
        </StatGrid>
      </div>

      <div className={styles.layout}>
        <div className={styles.main}>
          <Rise>
            <EscrowPanel block={b} provider={p ?? undefined} />
          </Rise>
          <Rise i={1}>
            <BidsPanel block={b} bids={bids.data} me={signer?.publicKey} />
          </Rise>
          {b.status === "delivering" || b.status === "settled" ? (
            <Rise i={2}>
              <Panel title="Resale" subtitle="Offers and trades in this claim series. Sellers pay a 1% fee." flush>
                <div className={ui.tableWrap}>
                  <table className={ui.table}>
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th className={ui.hidePhone}>Counterparty</th>
                        <th className={ui.num}>Quantity</th>
                        <th className={ui.num}>Price</th>
                        <th className={cx(ui.num, ui.hidePhone)}>Value</th>
                        <th className={ui.hidePhone}>When</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(asks.data ?? []).map((a) => (
                        <tr key={a.id}>
                          <td>
                            <Badge variant="tag" tone="neutral" mono>
                              offer
                            </Badge>
                          </td>
                          <td className={cx(ui.mono, ui.hidePhone)}>{a.seller === signer?.publicKey ? "you" : addr(a.seller)}</td>
                          <td className={ui.num}>{tokens(a.quantity)}</td>
                          <td className={ui.num}>{price(a.price)}</td>
                          <td className={cx(ui.num, ui.hidePhone)}>{usd(valueOf(a.quantity, a.price))}</td>
                          <td className={cx(ui.muted, ui.hidePhone)}>{relTime(a.createdAt, now)}</td>
                        </tr>
                      ))}
                      {(fills.data ?? []).slice(0, 8).map((f) => (
                        <tr key={f.id}>
                          <td>
                            <Badge variant="tag" tone="green" mono>
                              trade
                            </Badge>
                          </td>
                          <td className={cx(ui.mono, ui.hidePhone)}>
                            {f.seller === signer?.publicKey ? "you" : addr(f.seller)} → {f.buyer === signer?.publicKey ? "you" : addr(f.buyer)}
                          </td>
                          <td className={ui.num}>{tokens(f.quantity)}</td>
                          <td className={ui.num}>{price(f.price)}</td>
                          <td className={cx(ui.num, ui.hidePhone)}>{usd(valueOf(f.quantity, f.price))}</td>
                          <td className={cx(ui.muted, ui.hidePhone)}>{relTime(f.at, now)}</td>
                        </tr>
                      ))}
                      {asks.data?.length === 0 && fills.data?.length === 0 ? (
                        <tr>
                          <td colSpan={6} className={ui.muted}>
                            No offers or trades yet.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </Panel>
            </Rise>
          ) : null}
        </div>
        <aside className={styles.side}>
          <div className={styles.sticky}>
            <ActionPanel block={b} bids={bids.data ?? []} asks={asks.data ?? []} now={now} upcoming={upcoming} />
            <DevPanel block={b} now={now} upcoming={upcoming} />
          </div>
        </aside>
      </div>
    </>
  );
}

function Timeline({ block: b, now }: { block: Block; now: number }) {
  const steps = [
    { key: "commit", label: "Sealed bids", at: b.commitEndsAt, note: now < b.commitEndsAt ? "closes" : "closed" },
    { key: "reveal", label: "Reveal", at: b.revealEndsAt, note: now < b.revealEndsAt ? "closes" : "closed" },
    { key: "clear", label: "Clearing", at: b.revealEndsAt, note: "one price" },
    { key: "deliver", label: "Delivery", at: b.windowStartsAt, note: now < b.windowStartsAt ? "opens" : "opened" },
    { key: "settle", label: "Settlement", at: b.windowEndsAt, note: now < b.windowEndsAt ? "window ends" : "window ended" },
  ];
  const index =
    b.status === "commit"
      ? 0
      : b.status === "reveal"
        ? 1
        : b.status === "unsold"
          ? 2
          : b.status === "settled"
            ? 5
            : now < b.windowStartsAt
              ? 2
              : now <= b.windowEndsAt
                ? 3
                : 4;
  return (
    <ol className={styles.timeline} aria-label="Block lifecycle">
      {steps.map((s, i) => {
        const state = i < index ? "done" : i === index ? "current" : "todo";
        return (
          <li key={s.key} className={cx(styles.tStep, styles[`t-${state}`])}>
            <span className={styles.tBar}>
              <motion.span
                className={styles.tFill}
                initial={{ scaleX: 0 }}
                animate={{ scaleX: state === "done" ? 1 : state === "current" ? 0.5 : 0 }}
                transition={{ type: "spring", duration: 0.9, bounce: 0, delay: i * 0.08 }}
              />
            </span>
            <span className={styles.tLabel}>{s.label}</span>
            <span className={styles.tMeta}>
              {state === "current" && (s.key === "commit" || s.key === "reveal")
                ? `${s.note} in ${countdown(s.at, now)}`
                : s.key === "clear"
                  ? b.clearingPrice != null
                    ? `${price(b.clearingPrice)} per 1M`
                    : b.status === "unsold"
                      ? "below reserve"
                      : s.note
                  : `${s.note} ${dateTime(s.at)}`}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function EscrowPanel({ block: b, provider }: { block: Block; provider?: Provider }) {
  const cleared = b.clearingPrice != null && b.sold > 0;
  const refPrice = b.clearingPrice ?? b.reservePrice;
  const refSold = cleared ? b.sold : b.quantity;
  const sale = saleBreakdown(refSold, refPrice, b.bondShare);
  const d = deliveryState(refSold, refPrice, cleared ? b.delivered : 0);
  const exposure = cleared ? slashingExposure(b.sold, b.delivered, b.clearingPrice!, b.ledger.bondLocked) : null;
  const advanceW = 30;
  const releasedW = sale.escrow > 0 ? (d.escrowReleased / sale.escrow) * 70 : 0;
  return (
    <Panel
      title="Money flows"
      subtitle={
        cleared
          ? "Buyers' USDC sits in escrow. 30% went to the provider at sale; the rest releases as delivery receipts arrive."
          : `Projected at the reserve price if the whole block sells. The real figures use the clearing price.`
      }
    >
      <div className={styles.flowBar} aria-hidden="true">
        <motion.span className={styles.flowAdvance} initial={{ width: 0 }} animate={{ width: `${advanceW}%` }} transition={{ type: "spring", duration: 1, bounce: 0 }} />
        <motion.span className={styles.flowReleased} initial={{ width: 0 }} animate={{ width: `${releasedW}%` }} transition={{ type: "spring", duration: 1, bounce: 0, delay: 0.15 }} />
        <span className={styles.flowHeld} />
      </div>
      <div className={styles.flowLegend}>
        <span>
          <i className={styles.flowAdvance} /> advance at sale
        </span>
        <span>
          <i className={styles.flowReleased} /> released by receipts
        </span>
        <span>
          <i className={styles.flowHeld} /> still in escrow
        </span>
      </div>
      <div className={styles.flowGrid}>
        <KV
          rows={[
            ["Sale proceeds", usd(sale.proceeds)],
            ["Advance to provider (30%)", usd(sale.advance)],
            ["Escrow (70%)", usd(sale.escrow)],
            ["Released so far", usd(d.escrowReleased)],
            ["Still in escrow", usd(d.escrowRemaining)],
          ]}
        />
        <KV
          rows={[
            [`Provider bond (${pct(b.bondShare, 0)})`, usd(cleared ? b.ledger.bondLocked || sale.bond : sale.bond)],
            ["CUSP fee (5%)", usd(sale.fee)],
            ["Provider nets on full delivery", usd(sale.providerNet)],
            b.status === "settled"
              ? ["Refunded / penalty paid", `${usd(b.ledger.refunded)} / ${usd(b.ledger.penaltyPaid)}`]
              : ["Penalty if the window closed now", exposure ? usd(exposure.penalty) : "—"],
            ["Provider", provider ? provider.name : "—"],
          ]}
        />
      </div>
    </Panel>
  );
}

function BidsPanel({ block: b, bids, me }: { block: Block; bids?: Bid[]; me?: string }) {
  return (
    <Panel
      title={
        <>
          Sealed bids <Badge variant="outline" mono>{b.bidCount}</Badge>
        </>
      }
      subtitle="Each bid is a sha256 commitment and a USDC deposit. Prices and quantities appear only after the reveal phase opens."
      flush
    >
      <div className={ui.tableWrap}>
        <table className={ui.table}>
          <thead>
            <tr>
              <th>Bidder</th>
              <th className={ui.hidePhone}>Commitment</th>
              <th className={cx(ui.num, ui.hidePhone)}>Deposit</th>
              <th className={ui.num}>Price</th>
              <th className={ui.num}>Quantity</th>
              <th className={cx(ui.num, ui.hidePhone)}>Filled</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {(bids ?? []).map((bid) => (
              <tr key={bid.id}>
                <td className={ui.mono}>{bid.bidder === me ? <b>you</b> : addr(bid.bidder)}</td>
                <td className={cx(ui.mono, ui.muted, ui.hidePhone)}>{bid.commitment.slice(0, 10)}…</td>
                <td className={cx(ui.num, ui.hidePhone)}>{usd(bid.deposit)}</td>
                <td className={ui.num}>{bid.revealed ? price(bid.revealed.price) : <span className={ui.muted}>sealed</span>}</td>
                <td className={ui.num}>{bid.revealed ? tokens(bid.revealed.quantity) : <span className={ui.muted}>sealed</span>}</td>
                <td className={cx(ui.num, ui.hidePhone)}>{bid.filled ? tokens(bid.filled) : "—"}</td>
                <td>
                  <BidStatusTag status={bid.status} />
                </td>
              </tr>
            ))}
            {bids && bids.length === 0 ? (
              <tr>
                <td colSpan={7} className={ui.muted}>
                  No bids yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function ActionPanel({ block: b, bids, asks, now, upcoming }: { block: Block; bids: Bid[]; asks: Ask[]; now: number; upcoming: boolean }) {
  if (b.status === "commit") {
    return (
      <Panel title="Place a sealed bid" subtitle="Your price and quantity stay hidden until you reveal them.">
        {/* The ticket shows before sign-in: price and outcome first, the account at the moment of bidding. */}
        <CommitForm block={b} now={now} />
        <MyBids block={b} bids={bids} />
      </Panel>
    );
  }
  if (b.status === "reveal") {
    return (
      <Panel title="Reveal your bid" subtitle={`Reveal before ${dateTime(b.revealEndsAt)}. Unrevealed bids are ignored and their deposit returned.`}>
        <SignInGate title="Sign in to reveal" body="Reveal with the account that committed the bid.">
          <MyBids block={b} bids={bids} revealing />
        </SignInGate>
      </Panel>
    );
  }
  if (b.status === "delivering") {
    return (
      <Panel
        title={upcoming ? "Claims are trading" : "Redeem or resell"}
        subtitle={
          upcoming
            ? `The delivery window opens ${dateTime(b.windowStartsAt)}. Claims can be resold now.`
            : `Window closes ${relTime(b.windowEndsAt, now)}. Anything undelivered is refunded with a penalty from the bond.`
        }
      >
        <SignInGate title="Sign in to trade" body="Buy offers, list your claims or redeem them through the gateway.">
          <TradeBox block={b} asks={asks} upcoming={upcoming} />
        </SignInGate>
      </Panel>
    );
  }
  if (b.status === "settled") {
    const short = b.sold - b.delivered;
    return (
      <Panel title="Settled" subtitle="The window closed and escrow and bond paid out.">
        <KV
          rows={[
            ["Delivered", `${tokens(b.delivered)} of ${tokens(b.sold)}`],
            ["Undelivered", tokens(short)],
            ["Refunded to holders", usd(b.ledger.refunded)],
            ["Penalty from bond", usd(b.ledger.penaltyPaid)],
          ]}
        />
        {short > 0 ? <Note tone="warn">The shortfall was slashed and recorded on the provider&apos;s CUSP Score.</Note> : null}
      </Panel>
    );
  }
  return (
    <Panel title="Did not clear">
      <p className={styles.fine}>No bids reached the reserve price. Deposits were returned and the provider&apos;s bond unlocked.</p>
    </Panel>
  );
}

function CommitForm({ block: b, now }: { block: Block; now: number }) {
  const { client } = useCusp();
  const signer = useSigner();
  const signIn = useWalletModal();
  const { run, pending } = useAction();
  const [priceIn, setPrice] = useState(() => (Math.round((b.spotPrice ? b.spotPrice * 0.78 : b.reservePrice * 1.1) * 1000) / 1000).toString());
  const [qtyIn, setQty] = useState(() => String(Math.max(10, Math.round(b.quantity / MILLION / 10))));
  const [pad, setPad] = useState(20);
  const priceN = Number(priceIn);
  const qty = Math.round(Number(qtyIn) * MILLION);
  const value = valueOf(qty, priceN || 0);
  const deposit = round6(Math.ceil(value * (1 + pad / 100) * 100) / 100);
  const belowReserve = priceN > 0 && priceN < b.reservePrice;
  const tooMuch = qty > b.quantity;
  const valid = priceN > 0 && qty > 0 && !tooMuch && now < b.commitEndsAt;

  const submit = async () => {
    if (!signer) {
      signIn.open();
      return;
    }
    if (!client) return;
    const salt = randomHex(32);
    const commitment = bidCommitment(b.id, signer.publicKey, priceN, qty, salt);
    let signature: string | undefined;
    try {
      signature = await trySign(signer, utf8(commitment));
    } catch {
      return;
    }
    const bid = await run(
      "commit",
      () => client.commitBid(signer, { blockId: b.id, price: priceN, quantity: qty, salt, commitment, deposit, signature }),
      `Sealed bid committed with a ${usd(deposit)} deposit`,
    );
    // Chain mode seals the bid in the SDK and hands back its own salt and commitment.
    if (bid) saveBidSecret(bid.commitment, { blockId: b.id, price: priceN, quantity: qty, salt: bid.salt ?? salt });
  };

  const reserveChips = [0, 0.1, 0.25].map((up) => {
    const v = Math.round(b.reservePrice * (1 + up) * 10000) / 10000;
    return { value: String(v), label: price(v), sub: up === 0 ? "reserve" : `reserve +${Math.round(up * 100)}%` };
  });
  const qtyChips = [0.1, 0.25, 0.5, 1].map((share) => {
    const m = Math.max(1, Math.round((b.quantity * share) / MILLION));
    return { value: String(m), label: share === 1 ? "All" : `${Math.round(share * 100)}%`, sub: tokens(m * MILLION) };
  });

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) submit();
      }}
    >
      <Explainer title="Bid your highest price. Winners all pay one clearing price.">
        It can be lower than your bid, never higher. Nobody sees your bid until bidding closes.
      </Explainer>
      <Field label="Max price per 1M tokens" hint={b.spotPrice != null ? `Reserve ${price(b.reservePrice)} · provider spot ${price(b.spotPrice)}` : `Reserve ${price(b.reservePrice)}`}>
        <Input inputMode="decimal" value={priceIn} onChange={(e) => setPrice(e.target.value)} suffix="$ / 1M" aria-label="Price per 1M tokens" aria-invalid={belowReserve || undefined} />
      </Field>
      <Chips label="Price presets" options={reserveChips} value={reserveChips.find((c) => Number(c.value) === priceN)?.value ?? null} onChange={setPrice} />
      <Field label="Tokens" hint={`This block holds ${tokens(b.quantity)}`}>
        <Input inputMode="numeric" value={qtyIn} onChange={(e) => setQty(e.target.value)} suffix="M tok" aria-label="Quantity in millions of tokens" aria-invalid={tooMuch || undefined} />
      </Field>
      <Chips label="Share of the block" options={qtyChips} value={qtyChips.find((c) => Number(c.value) === Number(qtyIn))?.value ?? null} onChange={setQty} />
      <Field label={`Deposit pad +${pad}%`} hint="A larger deposit hides your bid size. What you don't pay comes back at clearing.">
        <input type="range" min={0} max={100} step={5} value={pad} onChange={(e) => setPad(Number(e.target.value))} className={styles.range} aria-label="Deposit pad" />
      </Field>
      {belowReserve ? <Note tone="warn">Below the reserve of {price(b.reservePrice)}: this bid cannot win.</Note> : null}
      {tooMuch ? <Note tone="warn">More than the {tokens(b.quantity)} this block holds.</Note> : null}
      <ActionButton type="submit" full busy={pending === "commit"} disabled={!valid}>
        {!valid ? "Enter a price and size" : signer ? `Bid ${usd(value)} for ${tokens(qty)}` : `Sign in to bid ${usd(value)} for ${tokens(qty)}`}
      </ActionButton>
      <Consequences
        rows={[
          ["Deposit locked now", usd(deposit)],
          ["Most you can pay", usd(value)],
          ["Over reserve", priceN > 0 ? pct(priceN / b.reservePrice - 1) : "—"],
          ["Bidding closes", `in ${countdown(b.commitEndsAt, now)}`],
        ]}
      />
      <p className={styles.fine}>
        Commits a sha256 hash of the block, your account key, price, quantity and a secret salt: the same hash the program checks at reveal. The salt stays in this browser; you need it to reveal.
      </p>
    </form>
  );
}

function MyBids({ block: b, bids, revealing }: { block: Block; bids: Bid[]; revealing?: boolean }) {
  const { client } = useCusp();
  const signer = useSigner();
  const { run, pending } = useAction();
  if (!signer) return null;
  const mine = bids.filter((x) => x.bidder === signer.publicKey);
  if (mine.length === 0) return revealing ? <p className={styles.fine}>You have no bids on this block.</p> : null;
  return (
    <div className={styles.myBids}>
      <p className={styles.subhead}>Your bids</p>
      {mine.map((bid) => {
        const secret = loadBidSecret(bid.commitment);
        return (
          <div key={bid.id} className={styles.myBid}>
            <div className={ui.cellStack}>
              <span className={ui.mono}>
                {secret ? `${tokens(secret.quantity)} at ${price(secret.price)}` : "secret not in this browser"}
              </span>
              <span className={ui.cellSub}>deposit {usd(bid.deposit)}</span>
            </div>
            {bid.status === "committed" && b.status === "reveal" && secret ? (
              <MiniButton
                solid
                busy={pending === bid.id}
                onClick={() =>
                  client &&
                  run(bid.id, () => client.revealBid(signer, { bidId: bid.id, price: secret.price, quantity: secret.quantity, salt: secret.salt }), "Bid revealed")
                }
              >
                Reveal {tokens(secret.quantity)} at {price(secret.price)}
              </MiniButton>
            ) : (
              <BidStatusTag status={bid.status} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function TradeBox({ block: b, asks, upcoming }: { block: Block; asks: Ask[]; upcoming: boolean }) {
  const { client } = useCusp();
  const signer = useSigner()!;
  const { run, pending } = useAction();
  const holdings = useCuspQuery((c) => c.listHoldings(signer.publicKey), [signer.publicKey]);
  const balance = useCuspQuery((c) => c.getUsdcBalance(signer.publicKey), [signer.publicKey]);
  const h = holdings.data?.find((x) => x.blockId === b.id);
  const offers = asks.filter((a) => a.seller !== signer.publicKey);
  const best = offers[0];
  const [buyQty, setBuyQty] = useState("10");
  const [sellQty, setSellQty] = useState("");
  const [sellPrice, setSellPrice] = useState(() => ((b.clearingPrice ?? b.spotPrice ?? b.reservePrice) * 1.08).toFixed(3));
  const buyTokens = Math.round(Number(buyQty) * MILLION);
  const sellTokens = Math.round(Number(sellQty) * MILLION);
  const sale = resaleProceeds(sellTokens || 0, Number(sellPrice) || 0);

  return (
    <div className={styles.trade}>
      <KV
        rows={[
          ["Your free claims", h ? tokens(h.amount) : "0"],
          ["In channels / listed", h ? `${tokens(h.inChannels)} / ${tokens(h.listed)}` : "0 / 0"],
          ["USDC balance", balance.data != null ? usd(balance.data) : "—"],
        ]}
      />
      {!upcoming && h && h.amount > 0 ? (
        <Link className={styles.redeemLink} href={`/app/gateway?block=${b.id}`}>
          Redeem in the gateway <span aria-hidden="true">→</span>
        </Link>
      ) : null}

      <div className={styles.tradeSection}>
        <p className={styles.subhead}>Buy from the best offer</p>
        {best ? (
          <>
            <div className={styles.formRow}>
              <Field label={`At ${price(best.price)}`} hint={`${tokens(best.quantity)} offered`}>
                <Input inputMode="numeric" value={buyQty} onChange={(e) => setBuyQty(e.target.value)} suffix="M tok" aria-label="Quantity to buy" />
              </Field>
            </div>
            <ActionButton
              full
              variant="secondary"
              busy={pending === "buy"}
              disabled={!(buyTokens > 0)}
              onClick={() =>
                client &&
                run("buy", () => client.fillAsk(signer, { askId: best.id, quantity: Math.min(buyTokens, best.quantity) }), (f) => `Bought ${tokens(f.quantity)} for ${usd(valueOf(f.quantity, f.price))}`)
              }
            >
              Buy {tokens(Math.min(buyTokens || 0, best.quantity))} for {usd(valueOf(Math.min(buyTokens || 0, best.quantity), best.price))}
            </ActionButton>
          </>
        ) : (
          <p className={styles.fine}>No offers from other holders right now. Offers appear here as holders list claims.</p>
        )}
      </div>

      {h && h.amount > 0 ? (
        <div className={styles.tradeSection}>
          <p className={styles.subhead}>Offer your claims</p>
          <div className={styles.formRow}>
            <Field label="Quantity" hint={`${tokens(h.amount)} free`}>
              <Input inputMode="numeric" placeholder={(h.amount / MILLION).toFixed(0)} value={sellQty} onChange={(e) => setSellQty(e.target.value)} suffix="M tok" aria-label="Quantity to offer" />
            </Field>
            <Field label="Price">
              <Input inputMode="decimal" value={sellPrice} onChange={(e) => setSellPrice(e.target.value)} suffix="$ / 1M" aria-label="Ask price" />
            </Field>
          </div>
          <ActionButton
            full
            busy={pending === "ask"}
            disabled={!(sellTokens > 0 && sellTokens <= h.amount && Number(sellPrice) > 0)}
            onClick={async () => {
              if (!client) return;
              const ok = await run("ask", () => client.placeAsk(signer, { blockId: b.id, quantity: sellTokens, price: Number(sellPrice) }), "Offer posted on the resale board");
              if (ok) setSellQty("");
            }}
          >
            {sellTokens > 0 && Number(sellPrice) > 0 ? `Offer ${tokens(sellTokens)} at ${price(Number(sellPrice))}` : "Post offer"}
          </ActionButton>
          <Consequences
            rows={[
              ["If filled, buyer pays", usd(sale.gross)],
              ["Resale fee (1%)", usd(sale.fee)],
              ["You receive", usd(sale.net)],
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}

function DevPanel({ block: b, now, upcoming }: { block: Block; now: number; upcoming: boolean }) {
  const local = useLocalClient();
  const { client } = useCusp();
  const { run, pending } = useAction();
  if (!client) return null;
  const windowOver = b.status === "delivering" && now > b.windowEndsAt;
  const short = b.sold - b.delivered;
  const settle = windowOver ? (
    <ActionButton full busy={pending === "settle"} onClick={() => run("settle", () => client.settleBlock(b.id), (x) => (x.sold > x.delivered ? "Settled short: holders refunded, bond slashed" : "Settled in full"))}>
      Settle block
    </ActionButton>
  ) : null;
  if (!local) {
    return settle ? (
      <Panel title="Settlement" subtitle="The window has closed. Anyone can settle.">
        {settle}
      </Panel>
    ) : null;
  }
  const label =
    b.status === "commit"
      ? "End bidding now"
      : b.status === "reveal"
        ? "Clear the auction now"
        : b.status === "delivering"
          ? upcoming
            ? "Open the delivery window now"
            : windowOver
              ? null
              : "End the delivery window now"
          : null;
  if (!label && !settle) return null;
  return (
    <Panel title="Local controls" subtitle="Move this block through its lifecycle without waiting. Local mode only." className={styles.dev}>
      <div className={styles.devBody}>
        {label ? (
          <MiniButton busy={pending === "skip"} onClick={() => run("skip", () => local.skipPhase(b.id), "Phase advanced")}>
            {label}
          </MiniButton>
        ) : null}
        {b.status === "delivering" && !upcoming && !windowOver && short > 0 ? (
          <p className={styles.fine}>
            {tokens(short)} still undelivered. Ending the window now settles it short: holders get {usd(valueOf(short, b.clearingPrice ?? 0))} back plus a penalty from the bond.
          </p>
        ) : null}
        {settle}
      </div>
    </Panel>
  );
}
