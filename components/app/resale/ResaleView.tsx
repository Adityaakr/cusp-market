"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import type { Ask, Block, Provider } from "@/lib/cusp";
import { addr, month, pct, price, relTime, tokens, usd } from "@/lib/cusp/format";
import { MILLION, resaleProceeds, valueOf } from "@/lib/cusp/math";
import { MODELS, modelInfo } from "@/lib/cusp/models";
import { SignInGate } from "../SignInGate";
import { useAction, useCusp, useCuspQuery, useNow, useSigner } from "../cusp";
import { ActionButton, Chips, Consequences, Empty, Field, Input, MiniButton, MiniTimeline, PageHeader, Panel, Select, Stat, StatGrid, cx, ui } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import pages from "../pages.module.css";
import styles from "./Resale.module.css";

/** Walk the cheapest offers until the wanted quantity is covered: the order a buyer would fill in. */
function planFill(offers: Ask[], want: number) {
  const legs: { ask: Ask; quantity: number }[] = [];
  let left = want;
  for (const a of offers) {
    if (left <= 0) break;
    const q = Math.min(left, a.quantity);
    legs.push({ ask: a, quantity: q });
    left -= q;
  }
  const filled = want - Math.max(0, left);
  const total = legs.reduce((s, l) => s + valueOf(l.quantity, l.ask.price), 0);
  return { legs, filled, total, avg: filled > 0 ? (total / filled) * MILLION : 0, short: Math.max(0, left) };
}

export function ResaleView() {
  const now = useNow(1000);
  const signer = useSigner();
  const params = useSearchParams();
  const [model, setModel] = useState<string>("all");
  const [wantIn, setWant] = useState("50");
  const asks = useCuspQuery((c) => c.listAsks(), []);
  const fills = useCuspQuery((c) => c.listFills(), []);
  const blocks = useCuspQuery((c) => c.listBlocks({ status: ["delivering", "settled"] }), []);
  const providers = useCuspQuery((c) => c.listProviders(), []);
  const blockById = new Map((blocks.data ?? []).map((b) => [b.id, b]));
  const providerById = new Map((providers.data ?? []).map((p) => [p.id, p]));
  const shown = (asks.data ?? []).filter((a) => model === "all" || blockById.get(a.blockId)?.model === model).sort((a, b) => a.price - b.price);
  const volume24 = (fills.data ?? []).filter((f) => f.at > now - 86_400_000).reduce((s, f) => s + valueOf(f.quantity, f.price), 0);
  const listed = (asks.data ?? []).reduce((s, a) => s + a.quantity, 0);
  const premiums = (asks.data ?? [])
    .map((a) => {
      const b = blockById.get(a.blockId);
      return b?.clearingPrice ? a.price / b.clearingPrice - 1 : null;
    })
    .filter((x): x is number => x != null);
  const want = Math.max(0, Math.round(Number(wantIn) * MILLION) || 0);
  const plan = planFill(
    shown.filter((a) => a.seller !== signer?.publicKey),
    want,
  );
  const rank = new Map(plan.legs.map((l, i) => [l.ask.id, i + 1]));
  const modelsListed = MODELS.filter((m) => (asks.data ?? []).some((a) => blockById.get(a.blockId)?.model === m.name));

  return (
    <>
      <PageHeader
        eyebrow="resale"
        title="Pass on capacity you will not use"
        description="Claims you won't redeem can be offered here until their delivery window closes, so the capacity reaches someone who needs it mid-window. Sellers pay a 1% fee. Claims are for using inference, not for investment."
      />
      <StatGrid cols={4}>
        <Stat label="Offers" value={(asks.data ?? []).length} format={(n) => Math.round(n).toString()} hint="open on the board" />
        <Stat label="Listed" value={listed} format={(n) => tokens(Math.round(n))} hint="claims for sale" />
        <Stat label="Traded, 24h" value={volume24} format={usd} hint="resale value" />
        <Stat
          label="Avg vs clearing"
          value={premiums.length ? premiums.reduce((a, b) => a + b, 0) / premiums.length : 0}
          format={(n) => `${n >= 0 ? "+" : ""}${pct(n)}`}
          hint="offer price over the auction price"
        />
      </StatGrid>

      <div className={cx(pages.twoCol, styles.layout)}>
        <div className={pages.col}>
          <section className={styles.intent} aria-label="What you need">
            <div className={styles.intentLine}>
              <span className={styles.intentWord}>I need</span>
              <Input className={styles.intentQty} inputMode="decimal" value={wantIn} onChange={(e) => setWant(e.target.value)} suffix="M tokens" aria-label="Tokens you need, in millions" />
              <span className={styles.intentWord}>of</span>
              <Select className={styles.intentModel} value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model">
                <option value="all">any model</option>
                {(modelsListed.length ? modelsListed : MODELS).map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </div>
            <IntentResult plan={plan} want={want} blockById={blockById} />
          </section>

          <Panel
            title="Offer board"
            subtitle={want > 0 && plan.legs.length ? "Cheapest first. Numbered rows fill your order, in that order." : "Cheapest first. Buying fills at the offer price; the claims land in your account."}
            flush
          >
            {shown.length === 0 ? (
              <Empty title="No offers yet" action={<Link href="/app#auctions">See open auctions</Link>}>
                {model === "all" ? "Nobody is selling right now. Claims also come from the next auction." : `No offers for ${model} right now.`}
              </Empty>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>Claim</th>
                      <th className={ui.num}>Quantity</th>
                      <th className={ui.num}>Price / 1M</th>
                      <th className={cx(ui.num, styles.wide)}>vs clearing</th>
                      <th className={styles.wide}>Delivery window</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    <AnimatePresence initial={false}>
                      {shown.map((a) => (
                        <AskRow
                          key={a.id}
                          ask={a}
                          block={blockById.get(a.blockId)}
                          provider={providerById.get(blockById.get(a.blockId)?.providerId ?? "")}
                          me={signer?.publicKey}
                          now={now}
                          rank={rank.get(a.id)}
                        />
                      ))}
                    </AnimatePresence>
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel title="Recent trades" flush>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>Claim</th>
                    <th className={styles.wide}>Seller → buyer</th>
                    <th className={ui.num}>Quantity</th>
                    <th className={ui.num}>Price</th>
                    <th className={cx(ui.num, styles.wide)}>Fee</th>
                    <th>When</th>
                  </tr>
                </thead>
                <tbody>
                  {(fills.data ?? []).slice(0, 12).map((f) => {
                    const b = blockById.get(f.blockId);
                    return (
                      <tr key={f.id}>
                        <td>
                          <Link className={cx(ui.mono, ui.linkish)} href={`/app/blocks/${f.blockId}`}>
                            {b?.mint ?? f.blockId}
                          </Link>
                        </td>
                        <td className={cx(ui.mono, styles.wide)}>
                          {f.seller === signer?.publicKey ? "you" : addr(f.seller)} → {f.buyer === signer?.publicKey ? "you" : addr(f.buyer)}
                        </td>
                        <td className={ui.num}>{tokens(f.quantity)}</td>
                        <td className={ui.num}>{price(f.price)}</td>
                        <td className={cx(ui.num, styles.wide)}>{usd(f.fee)}</td>
                        <td className={ui.muted}>{relTime(f.at, now)}</td>
                      </tr>
                    );
                  })}
                  {fills.data && fills.data.length === 0 ? (
                    <tr>
                      <td colSpan={6} className={ui.muted}>
                        No trades yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
        <aside className={pages.col}>
          <div className={pages.sticky}>
            <Panel title="Offer your claims" subtitle="List free claims at your price. Cancel any time before they fill.">
              <SignInGate title="Sign in to sell" body="List claims your account holds.">
                <SellForm preselect={params?.get("sell") ?? undefined} blockById={blockById} />
              </SignInGate>
            </Panel>
          </div>
        </aside>
      </div>
    </>
  );
}

/** The answer to "I need N tokens": how much the board covers, at what total, and one button to buy it. */
function IntentResult({ plan, want, blockById }: { plan: ReturnType<typeof planFill>; want: number; blockById: Map<string, Block> }) {
  const { client } = useCusp();
  const signer = useSigner();
  const wallet = useWalletModal();
  const { run, pending } = useAction();
  if (want <= 0) return <p className={styles.intentNote}>Enter how many tokens you need.</p>;
  if (plan.legs.length === 0) return <p className={styles.intentNote}>No offers cover this yet. Claims also come from the next auction.</p>;
  const buyAll = async () => {
    if (!signer) return wallet.open();
    if (!client) return;
    for (const [i, leg] of plan.legs.entries()) {
      const ok = await run(
        "intent",
        () => client.fillAsk(signer, { askId: leg.ask.id, quantity: leg.quantity }),
        (f) => `Bought ${tokens(f.quantity)} of ${blockById.get(leg.ask.blockId)?.mint ?? "claims"}${plan.legs.length > 1 ? ` (${i + 1} of ${plan.legs.length})` : ""}`,
      );
      if (!ok) break;
    }
  };
  return (
    <div className={styles.intentResult}>
      <dl className={styles.intentFigures}>
        <div>
          <dt>Covered</dt>
          <dd>
            {tokens(plan.filled)}
            {plan.short > 0 ? <span className={styles.intentShort}> of {tokens(want)}</span> : null}
          </dd>
        </div>
        <div>
          <dt>Average</dt>
          <dd>{price(plan.avg)}</dd>
        </div>
        <div>
          <dt>Offers</dt>
          <dd>{plan.legs.length}</dd>
        </div>
        <div>
          <dt>Total</dt>
          <dd className={styles.intentTotal}>{usd(plan.total)}</dd>
        </div>
      </dl>
      <MiniButton solid busy={pending === "intent"} onClick={buyAll}>
        {signer ? `Buy ${tokens(plan.filled)} for ${usd(plan.total)}` : `Sign in to buy ${tokens(plan.filled)}`}
      </MiniButton>
    </div>
  );
}

function AskRow({ ask: a, block: b, provider, me, now, rank }: { ask: Ask; block?: Block; provider?: Provider; me?: string; now: number; rank?: number }) {
  const { client } = useCusp();
  const signer = useSigner();
  const wallet = useWalletModal();
  const { run, pending } = useAction();
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState(() => String(a.quantity / MILLION));
  const qTokens = Math.min(a.quantity, Math.round(Number(qty) * MILLION));
  const mine = a.seller === me;
  const prem = b?.clearingPrice ? a.price / b.clearingPrice - 1 : null;
  return (
    <>
      <motion.tr layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className={rank ? styles.ranked : undefined}>
        <td>
          <div className={styles.claimCell}>
            <span className={cx(styles.rank, rank ? styles.rankOn : null)} aria-label={rank ? `Fills your order, ${rank}` : undefined}>
              {rank ?? ""}
            </span>
            <div className={ui.cellStack}>
              <span className={ui.strong}>
                <span className={pages.dot} style={{ background: modelInfo(b?.model ?? "").color, marginRight: 8 }} />
                {b?.model}
              </span>
              <span className={ui.cellSub}>
                <Link className={cx(ui.linkish, styles.mint)} href={`/app/blocks/${a.blockId}`}>
                  {b?.mint ?? a.blockId}
                </Link>
                {provider ? <span className={styles.wide}> · {provider.name}</span> : null}
              </span>
            </div>
          </div>
        </td>
        <td className={ui.num}>{tokens(a.quantity)}</td>
        <td className={ui.num}>{price(a.price)}</td>
        <td className={cx(ui.num, ui.muted, styles.wide)}>{prem == null ? "—" : `${prem >= 0 ? "+" : ""}${pct(prem)}`}</td>
        <td className={styles.wide}>
          {b ? (
            <div className={styles.windowCell}>
              <MiniTimeline
                from={b.windowStartsAt}
                to={b.windowEndsAt}
                start={Math.max(b.windowStartsAt, Math.min(now, b.windowEndsAt))}
                end={b.windowEndsAt}
                now={now}
                tone="info"
                label="Delivery window left"
              />
              <span className={ui.cellSub}>{now < b.windowStartsAt ? `opens ${month(b.deliveryMonth)}` : `ends ${relTime(b.windowEndsAt, now)}`}</span>
            </div>
          ) : (
            "—"
          )}
        </td>
        <td>
          <div className={pages.actionsCell}>
            {mine ? (
              <MiniButton busy={pending === "cancel"} onClick={() => client && signer && run("cancel", () => client.cancelAsk(signer, a.id), "Offer cancelled")}>
                Cancel
              </MiniButton>
            ) : (
              <MiniButton solid onClick={() => (signer ? setOpen((v) => !v) : wallet.open())}>
                {open ? "Close" : "Buy"}
              </MiniButton>
            )}
          </div>
        </td>
      </motion.tr>
      <AnimatePresence>
        {open && signer ? (
          <motion.tr key="buy" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <td colSpan={6} className={styles.buyRow}>
              <div className={pages.inlineForm} style={{ justifyContent: "flex-end", flexWrap: "wrap" }}>
                <span className={ui.muted}>Quantity</span>
                <Input className={pages.inlineInput} inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} suffix="M" aria-label="Quantity to buy" />
                <MiniButton
                  solid
                  busy={pending === "buy"}
                  disabled={!(qTokens > 0)}
                  onClick={async () => {
                    if (!client) return;
                    const f = await run("buy", () => client.fillAsk(signer, { askId: a.id, quantity: qTokens }), (x) => `Bought ${tokens(x.quantity)} of ${b?.mint}`);
                    if (f) setOpen(false);
                  }}
                >
                  Buy {tokens(qTokens || 0)} for {usd(valueOf(qTokens || 0, a.price))}
                </MiniButton>
              </div>
            </td>
          </motion.tr>
        ) : null}
      </AnimatePresence>
    </>
  );
}

function SellForm({ preselect, blockById }: { preselect?: string; blockById: Map<string, Block> }) {
  const { client } = useCusp();
  const signer = useSigner()!;
  const { run, pending } = useAction();
  const holdings = useCuspQuery((c) => c.listHoldings(signer.publicKey), [signer.publicKey]);
  const sellable = (holdings.data ?? []).filter((h) => h.amount > 0 && blockById.get(h.blockId)?.status === "delivering");
  const [blockId, setBlockId] = useState<string>(preselect ?? "");
  const [qty, setQty] = useState("");
  const [priceIn, setPrice] = useState("");
  useEffect(() => {
    if (!blockId && sellable[0]) setBlockId(sellable[0].blockId);
  }, [blockId, sellable]);
  const h = sellable.find((x) => x.blockId === blockId);
  const b = blockById.get(blockId);
  useEffect(() => {
    if (b?.clearingPrice && !priceIn) setPrice((b.clearingPrice * 1.1).toFixed(3));
  }, [b, priceIn]);
  const qTokens = Math.round(Number(qty) * MILLION);
  const p = Number(priceIn);
  const r = resaleProceeds(qTokens || 0, p || 0);
  if (holdings.data && sellable.length === 0) {
    return (
      <Empty title="Nothing to sell" action={<Link className={ui.linkish} href="/app#auctions">Win claims in an auction</Link>}>
        You hold no free claims in a live block.
      </Empty>
    );
  }
  return (
    <form
      className={pages.form}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!client || !h) return;
        const ok = await run("ask", () => client.placeAsk(signer, { blockId, quantity: qTokens, price: p }), "Offer posted");
        if (ok) setQty("");
      }}
    >
      <Field label="Claim">
        <Select value={blockId} onChange={(e) => setBlockId(e.target.value)} aria-label="Claim to sell">
          {sellable.map((x) => (
            <option key={x.blockId} value={x.blockId}>
              {blockById.get(x.blockId)?.mint} · {tokens(x.amount)} free
            </option>
          ))}
        </Select>
      </Field>
      <div className={pages.row}>
        <Field label="Quantity" hint={h ? `${tokens(h.amount)} free` : undefined}>
          <Input inputMode="decimal" value={qty} placeholder={h ? String(Math.floor(h.amount / MILLION)) : ""} onChange={(e) => setQty(e.target.value)} suffix="M tok" aria-label="Quantity to sell" />
        </Field>
        <Field label="Price" hint={b?.clearingPrice ? `cleared at ${price(b.clearingPrice)}` : undefined}>
          <Input inputMode="decimal" value={priceIn} onChange={(e) => setPrice(e.target.value)} suffix="$ / 1M" aria-label="Price per 1M" />
        </Field>
      </div>
      {b?.clearingPrice ? (
        <Chips
          label="Price presets"
          options={[0, 0.05, 0.1].map((up) => {
            const v = (b.clearingPrice! * (1 + up)).toFixed(3);
            return { value: v, label: price(Number(v)), sub: up === 0 ? "clearing" : `clearing +${Math.round(up * 100)}%` };
          })}
          value={priceIn}
          onChange={setPrice}
        />
      ) : null}
      <ActionButton type="submit" full busy={pending === "ask"} disabled={!h || !(qTokens > 0) || qTokens > (h?.amount ?? 0) || !(p > 0)}>
        {qTokens > 0 && p > 0 ? `Offer ${tokens(qTokens)} at ${price(p)}` : "Enter a quantity and price"}
      </ActionButton>
      <Consequences
        rows={[
          ["If it fills, the buyer pays", usd(r.gross)],
          ["Resale fee (1%)", usd(r.fee)],
          ["You receive", usd(r.net)],
        ]}
      />
    </form>
  );
}
