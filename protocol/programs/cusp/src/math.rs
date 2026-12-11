//! Pure arithmetic: token values, fee splits, the uniform-price clearing rule, the escrow release rule and the
//! CUSP Score. Amounts owed by a user round up; amounts paid out round down.

use anchor_lang::prelude::*;

use crate::{
    error::CuspError,
    state::{BookEntry, Provider, BPS, TOKENS_PER_PRICE_UNIT},
};

/// USDC value of `tokens` at `price` (micro-USDC per 1M tokens), rounded down.
pub fn value_floor(tokens: u64, price: u64) -> Result<u64> {
    let v = (tokens as u128) * (price as u128) / TOKENS_PER_PRICE_UNIT;
    u64::try_from(v).map_err(|_| error!(CuspError::Overflow))
}

/// USDC value of `tokens` at `price`, rounded up.
pub fn value_ceil(tokens: u64, price: u64) -> Result<u64> {
    let v = ((tokens as u128) * (price as u128)).div_ceil(TOKENS_PER_PRICE_UNIT);
    u64::try_from(v).map_err(|_| error!(CuspError::Overflow))
}

pub fn bps_floor(amount: u64, bps: u16) -> u64 {
    ((amount as u128) * (bps as u128) / BPS as u128) as u64
}

pub fn bps_ceil(amount: u64, bps: u16) -> u64 {
    ((amount as u128) * (bps as u128)).div_ceil(BPS as u128) as u64
}

/// `a * b / c` rounded down, for pro-rata shares.
pub fn mul_div(a: u64, b: u64, c: u64) -> u64 {
    if c == 0 {
        return 0;
    }
    ((a as u128) * (b as u128) / (c as u128)) as u64
}

/// Splits a protocol fee between the treasury and the model's developer.
pub fn split_fee(fee: u64, dev_share_bps: u16) -> (u64, u64) {
    let dev = bps_floor(fee, dev_share_bps);
    (fee - dev, dev)
}

/// Domain separator for sealed-bid commitments.
pub const BID_DOMAIN: &[u8] = b"CUSP-BID";

/// The commitment a bidder publishes in the commit phase.
pub fn bid_commitment(block: &Pubkey, bidder: &Pubkey, price: u64, qty: u64, salt: &[u8; 32]) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[BID_DOMAIN, block.as_ref(), bidder.as_ref(), &price.to_le_bytes(), &qty.to_le_bytes(), salt]).to_bytes()
}

pub fn model_hash(model_id: &str) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[model_id.as_bytes()]).to_bytes()
}

pub struct Clearing {
    pub clearing_price: u64,
    pub sold: u64,
}

/// Uniform-price clearing. Bids are ranked by price, highest first, ties in reveal order; they fill until the
/// block's quantity runs out, the marginal bid partially. Every winner pays the lowest accepted price.
/// Allocations are written into `entries`.
pub fn clear_uniform(entries: &mut [BookEntry], quantity: u64) -> Clearing {
    let mut order: Vec<usize> = (0..entries.len()).collect();
    // Stable sort keeps reveal order among equal prices.
    order.sort_by(|a, b| entries[*b].price.cmp(&entries[*a].price));
    let mut left = quantity;
    let mut clearing_price = 0u64;
    for i in order {
        let e = &mut entries[i];
        if left == 0 {
            e.alloc = 0;
            continue;
        }
        let take = e.qty.min(left);
        e.alloc = take;
        left -= take;
        clearing_price = e.price;
    }
    Clearing { clearing_price, sold: quantity - left }
}

/// Escrow released to the provider once `delivered` tokens are receipted: the delivered value beyond what the
/// advance already paid, capped at the escrow. Until delivery passes the advance nothing is released; after that,
/// the escrow left always equals the value of the undelivered tokens.
pub fn release_target(delivered: u64, price: u64, advance_paid: u64, escrow_total: u64) -> Result<u64> {
    Ok(value_floor(delivered, price)?.saturating_sub(advance_paid).min(escrow_total))
}

pub struct SettlementSplit {
    /// USDC taken from the bond: escrow shortfall first, then the penalty, capped at the locked bond.
    pub bond_take: u64,
    /// USDC set aside for holders of missed tokens.
    pub refund_pool: u64,
    pub refund_part: u64,
    pub penalty_part: u64,
    /// Escrow paid to the provider for tokens that were sold and never called (expired).
    pub to_provider: u64,
}

/// Settlement of a block at window end. Missed tokens are refunded at the clearing price from escrow and a penalty
/// of `penalty_bps` of their value is paid from the bond. If delivery stopped before the advance was covered the
/// escrow can fall short of the refund; the bond covers that first.
pub fn settle_split(missed: u64, price: u64, escrow_remaining: u64, bond_locked: u64, penalty_bps: u16) -> Result<SettlementSplit> {
    let missed_value = value_floor(missed, price)?;
    let from_escrow = missed_value.min(escrow_remaining);
    let shortfall = missed_value - from_escrow;
    let penalty = bps_ceil(missed_value, penalty_bps);
    let bond_take = shortfall.saturating_add(penalty).min(bond_locked);
    let refund_pool = from_escrow + bond_take;
    let refund_part = refund_pool.min(missed_value);
    Ok(SettlementSplit {
        bond_take,
        refund_pool,
        refund_part,
        penalty_part: refund_pool - refund_part,
        to_provider: escrow_remaining - from_escrow,
    })
}

/// P-17 economics invariants, checked whenever the parameters change. A provider that sells a block and then
/// delivers nothing keeps the advance less the fee (`advance - fee`) and loses `min(shortfall + penalty, bond)`,
/// where the shortfall equals the advance. Both terms of that `min` must leave it at least `bond_margin_bps` of the
/// proceeds worse off than if it had never listed:
/// - the bond binds: `bond + fee >= advance + margin`;
/// - the penalty binds: `penalty + fee >= margin`.
///
/// The numbers themselves are a K8 decision; these are only the relations between them. A block whose bond could
/// not be fully locked at clearing (`bond_shortfall > 0`) is outside this guarantee.
pub fn check_default_economics(advance_bps: u16, primary_fee_bps: u16, bond_bps: u16, penalty_bps: u16, bond_margin_bps: u16) -> Result<()> {
    let (a, f, b, p, m) = (advance_bps as u32, primary_fee_bps as u32, bond_bps as u32, penalty_bps as u32, bond_margin_bps as u32);
    require!(b + f >= a + m, CuspError::BondBelowAdvance);
    require!(p + f >= m, CuspError::PenaltyBelowMargin);
    Ok(())
}

/// P-17 throughput floor: a block's guaranteed rate over its window must cover its quantity with headroom,
/// `min_tpm * window_minutes >= quantity * coverage_bps / 10_000`, so a provider cannot sell more than it can serve.
pub fn throughput_covers(min_tpm: u64, window_secs: i64, quantity: u64, coverage_bps: u16) -> bool {
    let window_minutes = (window_secs.max(0) as u128) / 60;
    (min_tpm as u128) * window_minutes * (BPS as u128) >= (quantity as u128) * (coverage_bps as u128)
}

fn ratio_bps(num: u64, den: u64) -> u64 {
    if den == 0 {
        // No observations yet: neutral.
        return BPS / 2;
    }
    mul_div(num, BPS, den).min(BPS)
}

/// Average latency at or under 500 ms scores full marks, 5 s or more scores zero, linear in between.
pub fn latency_bps(sum_ms: u64, samples: u64) -> u64 {
    if samples == 0 {
        return BPS / 2;
    }
    let avg = sum_ms / samples;
    if avg <= 500 {
        BPS
    } else if avg >= 5_000 {
        0
    } else {
        BPS - (avg - 500) * BPS / 4_500
    }
}

/// CUSP Score in basis points: 50% share of called tokens delivered, 20% uptime, 20% spot checks passed, 10%
/// latency. Components with no observations count as neutral (50%).
pub fn score_bps(p: &Provider) -> u16 {
    let delivery = ratio_bps(p.tokens_delivered, p.tokens_delivered.saturating_add(p.tokens_missed));
    let uptime = ratio_bps(p.probes_ok, p.probes_total);
    let checks = p.spot_checks_passed as u64 + p.spot_checks_failed as u64;
    let spot = ratio_bps(p.spot_checks_passed as u64, checks);
    let latency = latency_bps(p.latency_ms_sum, p.latency_samples);
    ((delivery * 5_000 + uptime * 2_000 + spot * 2_000 + latency * 1_000) / BPS) as u16
}

#[cfg(test)]
mod tests {
    use super::*;

    const M: u64 = 1_000_000; // tokens in one claim, also micro-USDC in one USDC

    /// The product doc's worked example: a 1,000M-token block cleared at $0.30 per 1M tokens.
    #[test]
    fn worked_example() {
        let price = 300_000;
        let proceeds = value_ceil(1_000 * M, price).unwrap();
        assert_eq!(proceeds, 300 * M);
        assert_eq!(bps_ceil(proceeds, 2_000), 60 * M); // bond
        let advance = bps_floor(proceeds, 3_000);
        assert_eq!(advance, 90 * M);
        assert_eq!(proceeds - advance, 210 * M); // escrow
        let fee = bps_ceil(proceeds, 500);
        assert_eq!(fee, 15 * M);
        assert_eq!(advance - fee + (proceeds - advance), 285 * M); // provider net on full delivery
        // Buyer A resells 150M tokens at $0.33: receives $49.005 after the 1% fee.
        let cost = value_ceil(150 * M, 330_000).unwrap();
        assert_eq!(cost - bps_ceil(cost, 100), 49_005_000);
        // 900M delivered, 100M missed: escrow holds exactly the missed value, the bond pays a 50% penalty.
        let released = release_target(900 * M, price, advance, proceeds - advance).unwrap();
        assert_eq!(released, 180 * M);
        let s = settle_split(100 * M, price, proceeds - advance - released, 60 * M, 5_000).unwrap();
        assert_eq!(s.refund_part, 30 * M);
        assert_eq!(s.penalty_part, 15 * M);
        assert_eq!(s.refund_pool, 45 * M);
        assert_eq!(s.to_provider, 0);
    }

    #[test]
    fn uniform_price_partial_marginal() {
        let k = Pubkey::default();
        let mut e = vec![
            BookEntry { bidder: k, price: 280_000, qty: 400, alloc: 0 },
            BookEntry { bidder: k, price: 350_000, qty: 600, alloc: 0 },
            BookEntry { bidder: k, price: 300_000, qty: 600, alloc: 0 },
            BookEntry { bidder: k, price: 300_000, qty: 100, alloc: 0 },
        ];
        let c = clear_uniform(&mut e, 1_000);
        assert_eq!(c.sold, 1_000);
        assert_eq!(c.clearing_price, 300_000);
        assert_eq!(e.iter().map(|x| x.alloc).collect::<Vec<_>>(), vec![0, 600, 400, 0]);
    }

    #[test]
    fn undersubscribed_clears_at_lowest_bid() {
        let k = Pubkey::default();
        let mut e = vec![BookEntry { bidder: k, price: 310_000, qty: 300, alloc: 0 }, BookEntry { bidder: k, price: 260_000, qty: 200, alloc: 0 }];
        let c = clear_uniform(&mut e, 1_000);
        assert_eq!((c.sold, c.clearing_price), (500, 260_000));
    }

    #[test]
    fn shortfall_comes_from_bond_first() {
        // Nothing delivered: the 70% escrow cannot refund 100%, the bond covers the gap and then the penalty.
        let s = settle_split(1_000 * M, 300_000, 210 * M, 60 * M, 5_000).unwrap();
        assert_eq!(s.bond_take, 60 * M);
        assert_eq!(s.refund_pool, 270 * M);
        assert_eq!(s.penalty_part, 0);
    }

    /// P-17 over a parameter grid: whenever the parameters pass `check_default_economics`, a provider that sells a
    /// block and delivers none of it ends at least the margin worse off, with the clearing arithmetic
    /// (`clear_auction`) and the settlement arithmetic (`settle_split`) as the program runs them. Parameter sets the
    /// check rejects are confirmed to include profitable defaults, so the check is not looser than needed.
    #[test]
    fn full_default_never_pays() {
        let steps: Vec<u16> = (0..=20).map(|i| i * 500).collect();
        let fees: Vec<u16> = vec![0, 100, 500, 1_000];
        let (mut accepted, mut rejected_profitable) = (0u32, 0u32);
        for proceeds in [1u64, 999, 300 * M, 123_456_789] {
            for &advance in &steps {
                for &fee in fees.iter().filter(|&&f| f <= advance) {
                    for &bond in &steps {
                        for &penalty in &steps {
                            for &margin in &[0u16, 500, 1_000, 2_000] {
                                let adv = bps_floor(proceeds, advance);
                                let fee_paid = bps_ceil(proceeds, fee).min(adv);
                                let bond_locked = bps_ceil(proceeds, bond);
                                // Nothing delivered, everything missed (at a price of $1 per 1M tokens, the token count
                                // is the value): the escrow holds what the advance left.
                                let s = settle_split(proceeds, M, proceeds - adv, bond_locked, penalty).unwrap();
                                let net = (adv - fee_paid) as i128 - s.bond_take as i128;
                                let floor = -(bps_floor(proceeds, margin) as i128);
                                if check_default_economics(advance, fee, bond, penalty, margin).is_ok() {
                                    accepted += 1;
                                    // Rounding (advance down, fee and bond up) only ever favours the buyer.
                                    assert!(
                                        net <= floor + 1,
                                        "net {net} > {floor} at proceeds {proceeds} advance {advance} fee {fee} bond {bond} penalty {penalty} margin {margin}"
                                    );
                                    assert!(s.refund_part == proceeds.min(s.refund_pool));
                                } else if net > floor + 1 {
                                    rejected_profitable += 1;
                                }
                            }
                        }
                    }
                }
            }
        }
        assert!(accepted > 10_000 && rejected_profitable > 0, "accepted {accepted}, rejected-and-profitable {rejected_profitable}");
    }

    #[test]
    fn throughput_floor_rule() {
        // 30 days = 43,200 minutes. At 150% cover, 1,000M tokens need 34,723 tokens a minute.
        let window = 30 * 86_400;
        assert!(throughput_covers(34_723, window, 1_000 * M, 15_000));
        assert!(!throughput_covers(34_722, window, 1_000 * M, 15_000));
        assert!(throughput_covers(0, window, 1_000 * M, 0), "coverage 0 disables the floor");
        assert!(!throughput_covers(u64::MAX, -1, 1, 1), "an empty window covers nothing");
    }
}
