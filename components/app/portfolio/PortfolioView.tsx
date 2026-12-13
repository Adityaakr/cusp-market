"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { FAUCET_AMOUNT } from "@/lib/cusp";
import { addr, month, price, relTime, tokens, usd } from "@/lib/cusp/format";
import { MILLION, round6, valueOf } from "@/lib/cusp/math";
import { SignInGate } from "../SignInGate";
import { useAction, useCusp, useCuspQuery, useNow, useSigner } from "../cusp";
import { loadBidSecret } from "../secrets";
import { BidStatusTag, Empty, Meter, MiniButton, MiniLink, PageHeader, Panel, Rise, Stat, StatGrid, cx, ui } from "../ui";
import { modelInfo } from "@/lib/cusp/models";
import pages from "../pages.module.css";
import styles from "./Portfolio.module.css";

export function PortfolioView() {
  return (
    <>
      <PageHeader
        eyebrow="portfolio"
        title="Your claims, bids and channels"
        description="Everything your account holds in CUSP: claim tokens by block, sealed bids waiting to reveal, open payment channels and the receipts your requests produced."
      />
      <SignInGate title="Sign in to see your portfolio" body="Your claims, bids, channels and receipts, for your email account or your Solana wallet.">
        <Portfolio />
      </SignInGate>
    </>
  );
}

function Portfolio() {
  const signer = useSigner()!;
  const me = signer.publicKey;
  const now = useNow(1000);
  const { client } = useCusp();
  const { run, pending } = useAction();
  const balance = useCuspQuery((c) => c.getUsdcBalance(me), [me]);
  const holdings = useCuspQuery((c) => c.listHoldings(me), [me]);
  const bids = useCuspQuery((c) => c.listBids({ owner: me }), [me]);
  const channels = useCuspQuery((c) => c.listChannels(me), [me]);
  const receipts = useCuspQuery((c) => c.listReceipts({ owner: me, limit: 12 }), [me]);
  const blocks = useCuspQuery((c) => c.listBlocks(), []);
  const fills = useCuspQuery((c) => c.listFills(), []);
  const blockById = new Map((blocks.data ?? []).map((b) => [b.id, b]));

  const hs = holdings.data ?? [];
  const claimValue = hs.reduce((s, h) => {
    const b = blockById.get(h.blockId);
    return s + valueOf(h.amount + h.inChannels + h.listed, b?.clearingPrice ?? h.costBasis);
  }, 0);
  const allReceipts = useCuspQuery((c) => c.listReceipts({ owner: me, limit: 1000 }), [me]);
  const redeemedAll = (allReceipts.data ?? []).reduce((s, r) => s + r.totalTokens, 0);

  // All-in cost, as in the product doc's worked example.
  const paidAuction = (bids.data ?? []).reduce((s, b) => s + b.paid, 0);
  const myFills = fills.data ?? [];
  const boughtResale = myFills.filter((f) => f.buyer === me).reduce((s, f) => s + valueOf(f.quantity, f.price), 0);
  const soldResale = myFills.filter((f) => f.seller === me).reduce((s, f) => s + valueOf(f.quantity, f.price) - f.fee, 0);
  const netCost = round6(paidAuction + boughtResale - soldResale);
  // Claims not yet used are still worth what they cost; only the rest was spent on tokens used.
  const unusedAtCost = round6(hs.reduce((s, h) => s + valueOf(h.amount + h.inChannels + h.listed, h.costBasis), 0));
  const usedCost = Math.max(0, round6(netCost - unusedAtCost));
  const usedM = redeemedAll / MILLION;
  const effective = usedM > 0 ? usedCost / usedM : null;

  return (
    <>
      <StatGrid cols={4}>
        <Stat label="USDC" value={balance.data} format={usd} hint={client?.mode === "local" ? "demo balance in this browser" : "in this account"} />
        <Stat label="Claims held" value={claimValue} format={usd} hint={`${hs.length} claim series, at clearing`} />
        <Stat label="Redeemed" value={redeemedAll} format={(n) => tokens(Math.round(n))} hint={`${(allReceipts.data ?? []).length} receipts`} />
        <Stat
          label="Effective price"
          value={effective != null ? price(effective) : "—"}
          hint={effective != null ? "all-in, per 1M tokens used" : "after your first redemption"}
        />
      </StatGrid>

      <div className={pages.section}>
        <Rise>
          <Panel
            title="Claims"
            subtitle="Free claims can be redeemed through a payment channel or offered for resale until the window closes."
            actions={
              client?.hasFaucet ? (
                <MiniButton busy={pending === "faucet"} onClick={() => run("faucet", () => client.requestUsdc(me, FAUCET_AMOUNT), `${FAUCET_AMOUNT.toLocaleString("en-US")} USDC added from the local faucet`)}>
                  + {FAUCET_AMOUNT.toLocaleString("en-US")} USDC (local faucet)
                </MiniButton>
              ) : null
            }
            flush
          >
            {hs.length === 0 ? (
              <Empty title="No claims yet" action={<Link className={ui.linkish} href="/app#auctions">Bid in an auction</Link>}>
                Win a block in an auction or buy claims on the resale board.
              </Empty>
            ) : (
              <div className={ui.tableWrap}>
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th>Claim</th>
                      <th className={ui.num}>Held</th>
                      <th className={styles.wide}>Free · in channels · listed</th>
                      <th className={cx(ui.num, ui.hidePhone)}>Cost / 1M</th>
                      <th className={styles.wide}>Window</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {hs.map((h) => {
                      const b = blockById.get(h.blockId);
                      const open = b && b.status === "delivering" && now >= b.windowStartsAt && now <= b.windowEndsAt;
                      const held = h.amount + h.inChannels + h.listed;
                      return (
                        <tr key={h.blockId}>
                          <td>
                            <div className={ui.cellStack}>
                              <span className={ui.strong}>
                                <span className={pages.dot} style={{ background: modelInfo(b?.model ?? "").color, marginRight: 8 }} />
                                {b?.model ?? "—"}
                              </span>
                              <Link href={`/app/blocks/${h.blockId}`} className={cx(ui.cellSub, ui.mono, ui.linkish)}>
                                {b?.mint ?? h.blockId}
                              </Link>
                            </div>
                          </td>
                          <td className={ui.num}>{tokens(held)}</td>
                          <td className={styles.wide}>
                            <Split free={h.amount} channels={h.inChannels} listed={h.listed} />
                          </td>
                          <td className={cx(ui.num, ui.hidePhone)}>{price(h.costBasis)}</td>
                          <td className={cx(ui.muted, styles.wide)}>{b ? (open ? `ends ${relTime(b.windowEndsAt, now)}` : b.status === "settled" ? "settled" : `opens ${month(b.deliveryMonth)}`) : "—"}</td>
                          <td>
                            <div className={pages.actionsCell}>
                              {open && h.amount > 0 ? (
                                <MiniLink solid href={`/app/gateway?block=${h.blockId}`}>Redeem {tokens(h.amount)}</MiniLink>
                              ) : null}
                              {b?.status === "delivering" && h.amount > 0 ? (
                                <MiniLink href={`/app/resale?sell=${h.blockId}`}>Offer</MiniLink>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </Rise>
      </div>

      <div className={pages.twoColWide}>
        <div className={pages.col}>
          <Rise>
            <Panel title="Sealed bids" subtitle="Reveal opens when bidding closes. The price and salt stay in this browser until then." flush>
              {(bids.data ?? []).length === 0 ? (
                <Empty title="No bids">Bids you commit show here.</Empty>
              ) : (
                <div className={ui.tableWrap}>
                  <table className={ui.table}>
                    <thead>
                      <tr>
                        <th>Block</th>
                        <th className={ui.num}>Bid</th>
                        <th className={cx(ui.num, ui.hidePhone)}>Deposit</th>
                        <th className={ui.num}>Won</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(bids.data ?? []).map((bid) => {
                        const b = blockById.get(bid.blockId);
                        const secret = loadBidSecret(bid.commitment);
                        const v = bid.revealed ?? secret;
                        return (
                          <tr key={bid.id}>
                            <td>
                              <Link className={cx(ui.mono, ui.linkish)} href={`/app/blocks/${bid.blockId}`}>
                                {b?.mint ?? bid.blockId}
                              </Link>
                            </td>
                            <td className={ui.num}>{v ? `${tokens(v.quantity)} @ ${price(v.price)}` : "sealed"}</td>
                            <td className={cx(ui.num, ui.hidePhone)}>{usd(bid.deposit)}</td>
                            <td className={ui.num}>{bid.filled ? `${tokens(bid.filled)} · ${usd(bid.paid)}` : "—"}</td>
                            <td>
                              {bid.status === "committed" && b?.status === "reveal" ? (
                                <MiniLink solid href={`/app/blocks/${bid.blockId}`}>Reveal</MiniLink>
                              ) : (
                                <BidStatusTag status={bid.status} />
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </Rise>
          <Rise>
            <Panel title="Receipts" subtitle="Each redeemed request returns a receipt signed by the gateway. Receipts release escrow to the provider." flush>
              {(receipts.data ?? []).length === 0 ? (
                <Empty title="No receipts yet" action={<Link className={ui.linkish} href="/app/gateway">Open the gateway</Link>}>
                  Redeem claims in the gateway playground.
                </Empty>
              ) : (
                <div className={ui.tableWrap}>
                  <table className={ui.table}>
                    <thead>
                      <tr>
                        <th>Receipt</th>
                        <th className={ui.num}>Tokens</th>
                        <th className={cx(ui.num, ui.hidePhone)}>Latency</th>
                        <th className={ui.num}>Released</th>
                        <th className={ui.hidePhone}>Checks</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(receipts.data ?? []).map((r) => (
                        <tr key={r.id}>
                          <td>
                            <div className={ui.cellStack}>
                              <span className={ui.mono}>{r.id}</span>
                              <span className={ui.cellSub}>
                                {r.model} · {relTime(r.at, now)}
                              </span>
                            </div>
                          </td>
                          <td className={ui.num}>{r.totalTokens.toLocaleString("en-US")}</td>
                          <td className={cx(ui.num, ui.hidePhone)}>{r.latencyMs} ms</td>
                          <td className={ui.num}>{usd(r.released)}</td>
                          <td className={ui.hidePhone}>
                            <span className={pages.chips}>
                              <Badge variant="tag" tone="green" mono>
                                signed
                              </Badge>
                              {r.verification.spotChecked ? (
                                <Badge variant="tag" tone={r.verification.spotCheckPassed ? "green" : "red"} mono>
                                  spot check
                                </Badge>
                              ) : null}
                              {r.verification.attested ? (
                                <Badge variant="tag" tone="yellow" mono>
                                  TEE declared
                                </Badge>
                              ) : null}
                            </span>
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
        <div className={pages.col}>
          <Panel
            title="Net cost"
            subtitle="What you paid, less resale proceeds and the claims you still hold, spread over the tokens you used."
          >
            <CostLadder
              rows={[
                { label: "Paid at auction", value: paidAuction, kind: "add" },
                { label: "Bought on resale", value: boughtResale, kind: "add" },
                { label: "Resale proceeds, after the 1% fee", value: soldResale, kind: "sub" },
                { label: "Claims you still hold, at cost", value: unusedAtCost, kind: "sub" },
                { label: "Cost of tokens used", value: usedCost, kind: "total" },
              ]}
            />
            <div className={styles.perUnit}>
              <span>
                Per 1M tokens used
                <small>{redeemedAll > 0 ? `${tokens(redeemedAll)} used` : "Redeem claims to see this"}</small>
              </span>
              <b>{effective != null ? price(effective) : "—"}</b>
            </div>
          </Panel>
          <Rise i={1}>
            <Panel title="Payment channels" subtitle="Claims locked for per-request spending. Closing returns what is unspent." flush>
              {(channels.data ?? []).length === 0 ? (
                <Empty title="No channels">Open one in the gateway.</Empty>
              ) : (
                <ul className={styles.channels}>
                  {(channels.data ?? []).map((ch) => {
                    const b = blockById.get(ch.blockId);
                    return (
                      <li key={ch.id} className={styles.channel}>
                        <div className={styles.channelHead}>
                          <div className={ui.cellStack}>
                            <span className={cx(ui.mono, ui.strong)}>{ch.id.length > 16 ? addr(ch.id) : ch.id}</span>
                            <span className={ui.cellSub}>
                              {b?.mint} · session {addr(ch.sessionKey)}
                            </span>
                          </div>
                          {ch.status === "open" ? (
                            <MiniButton
                              busy={pending === ch.id}
                              onClick={() =>
                                client && run(ch.id, () => client.closeChannel(signer, ch.id), client.mode === "chain" ? "Close requested: the dispute period has started" : "Channel closed")
                              }
                            >
                              Close
                            </MiniButton>
                          ) : ch.status === "closing" ? (
                            ch.closableAt != null && ch.closableAt > now ? (
                              <Badge variant="tag" mono>
                                closing · {relTime(ch.closableAt, now).replace(/ ago$/, "")}
                              </Badge>
                            ) : (
                              <MiniButton busy={pending === ch.id} onClick={() => client && run(ch.id, () => client.closeChannel(signer, ch.id), "Channel closed, unspent claims returned")}>
                                Withdraw
                              </MiniButton>
                            )
                          ) : (
                            <Badge variant="tag" mono>
                              closed
                            </Badge>
                          )}
                        </div>
                        <Meter value={ch.spent} max={ch.deposit} tone="blue" label="Spent" />
                        <p className={styles.channelNote}>
                          {ch.spent.toLocaleString("en-US")} of {tokens(ch.deposit)} spent{ch.nonce ? ` · voucher #${ch.nonce}` : ""}
                          {ch.status === "closing" ? " · unspent claims can be withdrawn when the dispute period ends" : ""}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>
          </Rise>
        </div>
      </div>
    </>
  );
}

/** How a claim series is split: free to use or offer, locked in a payment channel, or listed for resale. */
function Split({ free, channels, listed }: { free: number; channels: number; listed: number }) {
  const total = Math.max(1, free + channels + listed);
  const seg = (v: number) => `${(v / total) * 100}%`;
  return (
    <div className={styles.split}>
      <span className={styles.splitBar} role="img" aria-label={`${tokens(free)} free, ${tokens(channels)} in channels, ${tokens(listed)} listed`}>
        <i className={styles.segFree} style={{ width: seg(free) }} />
        <i className={styles.segChannels} style={{ width: seg(channels) }} />
        <i className={styles.segListed} style={{ width: seg(listed) }} />
      </span>
      <span className={styles.splitText}>
        {tokens(free)} · {tokens(channels)} · {tokens(listed)}
      </span>
    </div>
  );
}

/** A short cost ladder: each line scaled against the gross paid, so the net reads at a glance. */
function CostLadder({ rows }: { rows: { label: string; value: number; kind: "add" | "sub" | "total" }[] }) {
  const gross = Math.max(1e-9, rows.filter((r) => r.kind === "add").reduce((sum, r) => sum + r.value, 0));
  return (
    <ul className={styles.ladder}>
      {rows.map((r) => (
        <li key={r.label} className={cx(styles.rung, r.kind === "total" && styles.rungTotal)}>
          <span className={styles.rungLabel}>{r.label}</span>
          <span className={styles.rungValue}>
            {r.kind === "sub" && r.value > 0 ? "− " : ""}
            {usd(r.value)}
          </span>
          <span className={styles.rungTrack} aria-hidden="true">
            <i className={styles[`rung-${r.kind}`]} style={{ width: `${Math.min(100, (r.value / gross) * 100)}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}
