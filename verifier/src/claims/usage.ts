/**
 * The daily usage root that funds model developers (docs/spec.md sections 3, 7 and 8): for each model manifest, the
 * developer share (dev_share_bps plus any royalty) of the day's independent-buyer spend, as the gateway billed it
 * (verifier/src/pricing.ts rounding: each request's share rounded up on its own). The leaves are
 * `"cusp.usage.v1" ‖ manifest_root ‖ epoch ‖ amount`; `fund_dev_vaults` moves exactly their total into the vaults.
 *
 * Independent buyers: the verifier's own canary accounts and any account in `excludeBuyers` (a provider's or a
 * developer's own accounts, when known) do not accrue a share. Requests the verifier credited count at the
 * recounted usage, so the developer's share falls with the buyer's bill.
 */
import type { FeedRecord } from "../api/contract";
import { encodeUsageLeaf } from "../leaves";
import { buildTree, hashLeaf, proofFor, toHex } from "../merkle";
import { buyerCost, type Usage } from "../pricing";
import { dayEpoch } from "../leaves";

export interface UsageEntry {
  manifestRoot: string;
  epoch: number;
  amountMicro: bigint;
  requests: number;
  bytes: string;
  hash: string;
  proof: string[];
}

export interface UsageDay {
  epoch: number;
  root: string;
  totalMicro: bigint;
  entries: UsageEntry[];
}

export function developerShare(rec: FeedRecord, usage?: Usage): bigint {
  const r = rec.receipt?.receipt;
  if (!r) return 0n;
  const u = usage ?? { promptTokens: r.promptTokens, completionTokens: r.completionTokens, cachedTokens: r.cachedTokens };
  const o = rec.offer;
  return buyerCost(u, { priceIn: BigInt(o.priceIn), priceOut: BigInt(o.priceOut), priceCached: BigInt(o.priceCached) }, { feeBps: o.feeBps, devShareBps: o.devShareBps, royaltyBps: o.royaltyBps }).developer;
}

export interface ShareRow {
  manifestRoot: string;
  buyer: string;
  shareMicro: bigint;
}

/** Share rows of one day from feed records (status ok, billed). */
export function shareRows(records: FeedRecord[], epoch: number, fairUsage?: (requestId: string) => Usage | undefined): ShareRow[] {
  return records
    .filter((rec) => dayEpoch(rec.ts) === epoch && rec.status === "ok" && BigInt(rec.billedMicro) > 0n)
    .map((rec) => ({ manifestRoot: rec.manifestRoot, buyer: rec.buyer, shareMicro: developerShare(rec, fairUsage?.(rec.requestId)) }));
}

export function usageDay(records: FeedRecord[], epoch: number, opts: { excludeBuyers?: Set<string>; fairUsage?: (requestId: string) => Usage | undefined } = {}): UsageDay {
  return usageTree(shareRows(records, epoch, opts.fairUsage), epoch, opts.excludeBuyers);
}

export function usageTree(rows: ShareRow[], epoch: number, excludeBuyers?: Set<string>): UsageDay {
  const per = new Map<string, { amount: bigint; requests: number }>();
  for (const r of rows) {
    if (excludeBuyers?.has(r.buyer) || r.shareMicro === 0n) continue;
    const e = per.get(r.manifestRoot) ?? { amount: 0n, requests: 0 };
    e.amount += r.shareMicro;
    e.requests++;
    per.set(r.manifestRoot, e);
  }
  const leaves = [...per].sort(([a], [b]) => (a < b ? -1 : 1)).map(([manifestRoot, e]) => ({ manifestRoot, e, bytes: encodeUsageLeaf({ manifestRoot, epoch, amountMicro: e.amount }) }));
  if (!leaves.length) return { epoch, root: "", totalMicro: 0n, entries: [] };
  const tree = buildTree(leaves.map((l) => hashLeaf(l.bytes)));
  const entries = leaves.map((l) => ({ manifestRoot: l.manifestRoot, epoch, amountMicro: l.e.amount, requests: l.e.requests, bytes: toHex(l.bytes), hash: toHex(hashLeaf(l.bytes)), proof: proofFor(tree, hashLeaf(l.bytes)).map(toHex) }));
  return { epoch, root: toHex(tree.root), totalMicro: entries.reduce((a, e) => a + e.amountMicro, 0n), entries };
}
