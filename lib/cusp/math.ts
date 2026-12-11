/**
 * CUSP market arithmetic: fees, the sealed uniform-price auction, escrow
 * release, resale and slashing. Pure functions, shared by the local client
 * and the UI previews. Checked against the product doc's worked example in
 * `math.test.mts` (`npm run test:cusp`).
 *
 * Units: token quantities in whole tokens, prices in USDC per 1M tokens,
 * money in USDC rounded to 6 decimals.
 */

/** CUSP fee on primary sales, paid by the provider. */
export const PRIMARY_FEE = 0.05;
/** CUSP fee on resales, paid by the seller. */
export const RESALE_FEE = 0.01;
/** Share of sale proceeds paid to the provider at sale. */
export const ADVANCE_SHARE = 0.3;
/** Default provider bond, as a share of proceeds. */
export const DEFAULT_BOND_SHARE = 0.2;
/** Penalty from the bond, as a share of the refund for undelivered tokens. */
export const PENALTY_RATE = 0.5;

export const MILLION = 1_000_000;

export function round6(x: number): number {
  return Math.round(x * MILLION) / MILLION;
}

/** USDC value of `tokens` at `price` per 1M. */
export function valueOf(tokens: number, price: number): number {
  return round6((tokens / MILLION) * price);
}

export type SaleBreakdown = {
  proceeds: number;
  bond: number;
  advance: number;
  escrow: number;
  fee: number;
  /** What the provider keeps if every token is delivered. */
  providerNet: number;
};

/** Money flows of a primary sale of `sold` tokens at `clearingPrice`. */
export function saleBreakdown(sold: number, clearingPrice: number, bondShare = DEFAULT_BOND_SHARE): SaleBreakdown {
  const proceeds = valueOf(sold, clearingPrice);
  const fee = round6(proceeds * PRIMARY_FEE);
  const advance = round6(proceeds * ADVANCE_SHARE);
  return {
    proceeds,
    bond: round6(proceeds * bondShare),
    advance,
    escrow: round6(proceeds - advance),
    fee,
    providerNet: round6(proceeds - fee),
  };
}

export type SealedBid = { id: string; price: number; quantity: number; at: number };

export type AuctionResult = {
  /** One price for every winner, USDC per 1M. Null when nothing cleared. */
  clearingPrice: number | null;
  sold: number;
  fills: { id: string; filled: number }[];
};

/**
 * Sealed uniform-price auction. Revealed bids at or above the reserve are
 * filled from the highest price down until supply runs out (earlier commits
 * win ties). Every winner pays the lowest accepted price.
 */
export function clearAuction(bids: SealedBid[], supply: number, reserve: number): AuctionResult {
  const eligible = bids
    .filter((b) => b.price >= reserve && b.quantity > 0)
    .sort((a, b) => b.price - a.price || a.at - b.at);
  let remaining = supply;
  let clearingPrice: number | null = null;
  const fills: { id: string; filled: number }[] = [];
  for (const bid of eligible) {
    if (remaining <= 0) break;
    const filled = Math.min(bid.quantity, remaining);
    remaining -= filled;
    clearingPrice = bid.price;
    fills.push({ id: bid.id, filled });
  }
  const filledIds = new Set(fills.map((f) => f.id));
  for (const bid of bids) if (!filledIds.has(bid.id)) fills.push({ id: bid.id, filled: 0 });
  return { clearingPrice, sold: supply - remaining, fills };
}

export type DeliveryState = {
  deliveredValue: number;
  /** Escrow released so far. The advance covers the first deliveries. */
  escrowReleased: number;
  escrowRemaining: number;
  /** Primary fee accrued on delivered value. */
  feeAccrued: number;
  /** What the provider has received in cash: advance + released escrow - fees. */
  providerReceived: number;
};

/**
 * Escrow release as receipts arrive. The advance is credited against the first
 * deliveries; after that, each delivered token releases its clearing value from
 * escrow, net of the primary fee.
 */
export function deliveryState(sold: number, clearingPrice: number, delivered: number): DeliveryState {
  const { proceeds, advance, escrow } = saleBreakdown(sold, clearingPrice);
  const deliveredValue = Math.min(valueOf(delivered, clearingPrice), proceeds);
  const escrowReleased = round6(Math.min(Math.max(0, deliveredValue - advance), escrow));
  const feeAccrued = round6(deliveredValue * PRIMARY_FEE);
  return {
    deliveredValue,
    escrowReleased,
    escrowRemaining: round6(escrow - escrowReleased),
    feeAccrued,
    providerReceived: round6(advance + escrowReleased - feeAccrued),
  };
}

export type SlashResult = {
  /** Refund to claim holders at the clearing price. */
  refund: number;
  /** Paid from escrow. */
  refundFromEscrow: number;
  /** Escrow shortfall covered by the bond. */
  refundFromBond: number;
  /** Penalty paid to claim holders from the bond. */
  penalty: number;
  total: number;
  /** Bond returned to the provider. */
  bondReturned: number;
};

/**
 * Settlement of undelivered tokens at window end: refund at the clearing price,
 * first from escrow, then from the bond; then a penalty from what bond is left.
 */
export function slash(
  undelivered: number,
  clearingPrice: number,
  escrowRemaining: number,
  bond: number,
): SlashResult {
  const refund = valueOf(undelivered, clearingPrice);
  const refundFromEscrow = round6(Math.min(refund, escrowRemaining));
  const refundFromBond = round6(Math.min(refund - refundFromEscrow, bond));
  const bondLeft = round6(bond - refundFromBond);
  const penalty = round6(Math.min(refund * PENALTY_RATE, bondLeft));
  return {
    refund,
    refundFromEscrow,
    refundFromBond,
    penalty,
    total: round6(refundFromEscrow + refundFromBond + penalty),
    bondReturned: round6(bondLeft - penalty),
  };
}

export type ResaleProceeds = { gross: number; fee: number; net: number };

export function resaleProceeds(quantity: number, price: number): ResaleProceeds {
  const gross = valueOf(quantity, price);
  const fee = round6(gross * RESALE_FEE);
  return { gross, fee, net: round6(gross - fee) };
}

/** Penalty a provider would pay if its window closed now, capped by the bond. */
export function slashingExposure(
  sold: number,
  delivered: number,
  clearingPrice: number,
  bond: number,
): { undelivered: number; refund: number; penalty: number; coverage: number } {
  const undelivered = Math.max(0, sold - delivered);
  const refund = valueOf(undelivered, clearingPrice);
  const penalty = round6(Math.min(refund * PENALTY_RATE, bond));
  return { undelivered, refund, penalty, coverage: refund > 0 ? bond / (refund * PENALTY_RATE) : Infinity };
}

/** Discount of `price` to `spot`, 0..1. */
export function discount(price: number, spot: number): number {
  return spot > 0 ? (spot - price) / spot : 0;
}

/** Inputs to the CUSP Score, as a provider's public record carries them. */
export type ScoreInputs = {
  deliveredShare: number;
  uptime: number;
  spotChecksRun: number;
  spotChecksPassed: number;
  latencyMs: number;
};

/**
 * CUSP Score out of 100, the program's formula (protocol math.rs `score_bps`):
 * 50% share of called tokens delivered, 20% uptime, 20% spot checks passed,
 * 10% latency (500 ms or less scores full marks, 5 s or more scores zero).
 * A component with no observations counts as neutral (50%).
 */
export function cuspScore(r: ScoreInputs): number {
  const spot = r.spotChecksRun > 0 ? r.spotChecksPassed / r.spotChecksRun : 0.5;
  const latency = r.latencyMs <= 500 ? 1 : r.latencyMs >= 5000 ? 0 : 1 - (r.latencyMs - 500) / 4500;
  return 100 * (0.5 * r.deliveredShare + 0.2 * r.uptime + 0.2 * spot + 0.1 * latency);
}
