/**
 * The public network ledger (`/app/network`): where buyers' USDC is and where it went. Every figure is a sum of
 * per-block counters the program keeps (chain mode) or the demo simulates (local mode), so it can be checked
 * block by block on the lot pages. Pure, no React; see network.test.mts.
 */
import type { Block, MarketStats, ModelUsage, Provider } from "./types";

export type NetworkLedger = {
  /** Paid by winning bidders at clearing. */
  primarySales: number;
  /** Advance paid to providers at clearing. */
  advancesPaid: number;
  /** Escrow released to providers as delivery receipts settled. */
  escrowReleased: number;
  /** USDC still in escrow on live blocks. */
  inEscrow: number;
  /** Refunds paid to buyers for missed tokens. */
  refunds: number;
  /** Penalties paid from provider bonds on misses. */
  bondPenalties: number;
  /** Fees the protocol collected. */
  fees: number;
  /** Royalties paid to model developers; null where the data source does not track them (local demo). */
  royalties: number | null;
  /** USDC in provider bond vaults. */
  bondsPosted: number;
  bondsLocked: number;
  /** Blocks whose window settled, and how many of those had a miss. */
  blocksSettled: number;
  blocksWithMiss: number;
};

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const sum = <T,>(xs: T[], f: (x: T) => number) => r6(xs.reduce((a, x) => a + f(x), 0));

export function networkLedger(input: { blocks: Block[]; providers: Provider[]; usage: ModelUsage[]; stats: MarketStats }): NetworkLedger {
  const { blocks, providers, usage, stats } = input;
  const settled = blocks.filter((b) => b.status === "settled");
  const devTracked = usage.some((u) => u.devEarned != null);
  return {
    primarySales: sum(blocks, (b) => b.ledger.proceeds),
    advancesPaid: sum(blocks, (b) => b.ledger.advancePaid),
    escrowReleased: sum(blocks, (b) => b.ledger.escrowReleased),
    inEscrow: r6(stats.escrowHeld),
    refunds: sum(blocks, (b) => b.ledger.refunded),
    bondPenalties: sum(blocks, (b) => b.ledger.penaltyPaid),
    fees: r6(stats.feesCollected),
    royalties: devTracked ? sum(usage, (u) => u.devEarned ?? 0) : null,
    bondsPosted: sum(providers, (p) => p.bond),
    bondsLocked: sum(providers, (p) => p.bondLocked),
    blocksSettled: settled.length,
    blocksWithMiss: settled.filter((b) => b.ledger.penaltyPaid > 0 || b.delivered < b.sold).length,
  };
}

export type MonthFlow = { month: string; advances: number; released: number; refunds: number };

/** USDC moved per delivery month, oldest first: what providers received and what buyers got back. */
export function flowsByMonth(blocks: Block[]): MonthFlow[] {
  const by = new Map<string, MonthFlow>();
  for (const b of blocks) {
    if (b.ledger.proceeds <= 0) continue;
    const m = by.get(b.deliveryMonth) ?? { month: b.deliveryMonth, advances: 0, released: 0, refunds: 0 };
    m.advances = r6(m.advances + b.ledger.advancePaid);
    m.released = r6(m.released + b.ledger.escrowReleased);
    m.refunds = r6(m.refunds + b.ledger.refunded);
    by.set(b.deliveryMonth, m);
  }
  return [...by.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/**
 * Link to a transaction on Solana Explorer. Any cluster but mainnet (the local validator included) uses
 * Explorer's custom-cluster mode pointed at the app's own RPC, which the browser opening the link reads.
 */
export function explorerTxUrl(signature: string, rpcUrl: string): string {
  const cluster = /mainnet/.test(rpcUrl) ? "" : `?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
  return `https://explorer.solana.com/tx/${signature}${cluster}`;
}
