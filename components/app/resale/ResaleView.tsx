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
import { ActionButton, Empty, Field, Input, MiniButton, PageHeader, Panel, Rise, Segmented, Select, Stat, StatGrid, cx, ui } from "../ui";
import { useWalletModal } from "../wallet/WalletButton";
import pages from "../pages.module.css";

export function ResaleView() {
  const now = useNow(1000);
  const signer = useSigner();
  const params = useSearchParams();
  const [model, setModel] = useState<string>("all");
  const asks = useCuspQuery((c) => c.listAsks(), []);
  const fills = useCuspQuery((c) => c.listFills(), []);
  const blocks = useCuspQuery((c) => c.listBlocks({ status: ["delivering", "settled"] }), []);
  const providers = useCuspQuery((c) => c.listProviders(), []);
  const blockById = new Map((blocks.data ?? []).map((b) => [b.id, b]));
  const providerById = new Map((providers.data ?? []).map((p) => [p.id, p]));
  const shown = (asks.data ?? []).filter((a) => model === "all" || blockById.get(a.blockId)?.model === model);
  const volume24 = (fills.data ?? []).filter((f) => f.at > now - 86_400_000).reduce((s, f) => s + valueOf(f.quantity, f.price), 0);
  const listed = (asks.data ?? []).reduce((s, a) => s + a.quantity, 0);
  const premiums = (asks.data ?? [])
    .map((a) => {
      const b = blockById.get(a.blockId);
      return b?.clearingPrice ? a.price / b.clearingPrice - 1 : null;
    })
    .filter((x): x is number => x != null);

  return (
    <>
      <PageHeader
        eyebrow="resale"
        title="Pass on capacity you will not use"
        description="Claims you will not redeem can be offered here until their delivery window closes, so the capacity goes to someone who needs it mid-window. Sellers pay a 1% fee. Claims are for using inference, not for investment."
      />
      <StatGrid cols={4}>
        <Stat i={0} label="Offers" value={(asks.data ?? []).length} format={(n) => Math.round(n).toString()} hint="open on the board" />
        <Stat i={1} label="Listed" value={listed} format={(n) => tokens(Math.round(n))} hint="claims for sale" />
        <Stat i={2} label="Traded, 24h" value={volume24} format={usd} hint="resale value" />
        <Stat
          i={3}
          label="Avg vs clearing"
          value={premiums.length ? premiums.reduce((a, b) => a + b, 0) / premiums.length : 0}
          format={(n) => `${n >= 0 ? "+" : ""}${pct(n)}`}
          hint="offer price over the auction price"
        />
      </StatGrid>

      <div className={pages.twoCol}>
        <div className={pages.col}>
          <div className={pages.toolbar} style={{ margin: 0 }}>
            <Segmented
              label="Model filter"
              value={model}
              onChange={setModel}
              options={[{ value: "all", label: "All models" }, ...MODELS.map((m) => ({ value: m.name, label: m.name }))]}
            />
          </div>
          <Rise>
            <Panel title="Offer board" subtitle="Cheapest first. Buying fills at the offer price; the claims land in your account." flush>
              {shown.length === 0 ? (
                <Empty title="No offers">{model === "all" ? "Nobody is selling right now." : `No offers for ${model}.`}</Empty>
              ) : (
                <div className={ui.tableWrap}>
                  <table className={ui.table}>
                    <thead>
                      <tr>
                        <th>Claim</th>
                        <th>Provider</th>
                        <th className={ui.num}>Quantity</th>
                        <th className={ui.num}>Price</th>
                        <th className={ui.num}>vs clearing</th>
                        <th>Window</th>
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
                          />
                        ))}
                      </AnimatePresence>
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </Rise>
          <Rise>
            <Panel title="Recent trades" flush>
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>Claim</th>
                      <th>Seller → buyer</th>
                      <th className={ui.num}>Quantity</th>
                      <th className={ui.num}>Price</th>
                      <th className={ui.num}>Fee</th>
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
                          <td className={ui.mono}>
                            {f.seller === signer?.publicKey ? "you" : addr(f.seller)} → {f.buyer === signer?.publicKey ? "you" : addr(f.buyer)}
                          </td>
                          <td className={ui.num}>{tokens(f.quantity)}</td>
                          <td className={ui.num}>{price(f.price)}</td>
                          <td className={ui.num}>{usd(f.fee)}</td>
                          <td className={ui.muted}>{relTime(f.at, now)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Panel>
          </Rise>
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

function AskRow({ ask: a, block: b, provider, me, now }: { ask: Ask; block?: Block; provider?: Provider; me?: string; now: number }) {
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
      <motion.tr layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
        <td>
          <div className={ui.cellStack}>
            <Link className={cx(ui.mono, ui.strong)} href={`/app/blocks/${a.blockId}`}>
              {b?.mint ?? a.blockId}
            </Link>
            <span className={ui.cellSub}>
              <span className={pages.dot} style={{ background: modelInfo(b?.model ?? "").color, marginRight: 6 }} />
              {b?.model}
            </span>
          </div>
        </td>
        <td>{provider?.name ?? "—"}</td>
        <td className={ui.num}>{tokens(a.quantity)}</td>
        <td className={ui.num}>{price(a.price)}</td>
        <td className={ui.num}>{prem == null ? "—" : `${prem >= 0 ? "+" : ""}${pct(prem)}`}</td>
        <td className={ui.muted}>{b ? (now < b.windowStartsAt ? `opens ${month(b.deliveryMonth)}` : `ends ${relTime(b.windowEndsAt, now)}`) : "—"}</td>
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
            <td colSpan={7} style={{ background: "rgb(252,252,252)" }}>
              <div className={pages.inlineForm} style={{ justifyContent: "flex-end", flexWrap: "wrap" }}>
                <span className={cx("t-body-14", ui.muted)}>Quantity</span>
                <Input className={pages.inlineInput} inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} suffix="M" aria-label="Quantity to buy" />
                <span className={cx(ui.mono, ui.muted)}>= {usd(valueOf(qTokens || 0, a.price))}</span>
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
                  Confirm purchase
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
      <div className={pages.preview}>
        <p className={pages.previewTitle}>If it fills</p>
        <div className={ui.cellStack}>
          <span className={ui.mono}>
            {usd(r.gross)} − {usd(r.fee)} fee = <b>{usd(r.net)}</b>
          </span>
        </div>
      </div>
      <ActionButton type="submit" full busy={pending === "ask"} disabled={!h || !(qTokens > 0) || qTokens > (h?.amount ?? 0) || !(p > 0)}>
        Post offer
      </ActionButton>
    </form>
  );
}
