//! list_resale, buy_resale, cancel_resale, settle_block, claim_refund: success and failure paths, including
//! slashing when delivery stops before the advance is covered.

mod common;

use {common::*, solana_signer::Signer};

#[test]
fn resale_board() {
    let mut env = Env::new();
    let m = env.model("m", 1_000);
    let p = env.provider_with_bond(100);
    let seller = env.wallet(100);
    let buyer = env.wallet(100);
    let b = sold_block(&mut env, &p, &m, &seller, 100 * M, 300_000);
    let ix = env.ix_list_resale(&b, &seller.pubkey(), 0, 0, 350_000);
    expect_err(env.exec(&seller, ix), "ZeroAmount");
    let ix = env.ix_list_resale(&b, &seller.pubkey(), 0, 40 * M, 350_000);
    env.exec(&seller, ix).unwrap();
    assert_eq!(env.balance(&ata(&seller.pubkey(), &b.claim_mint)), 60 * M);
    // Price limit and size.
    let ix = env.ix_buy_resale(&b, &buyer.pubkey(), &seller.pubkey(), 0, 10 * M, 349_999);
    expect_err(env.exec(&buyer, ix), "PriceAboveLimit");
    let ix = env.ix_buy_resale(&b, &buyer.pubkey(), &seller.pubkey(), 0, 41 * M, 350_000);
    expect_err(env.exec(&buyer, ix), "ListingTooSmall");
    let seller_before = env.usdc_of(&seller.pubkey());
    let treasury_before = env.balance(&env.treasury.clone());
    let ix = env.ix_buy_resale(&b, &buyer.pubkey(), &seller.pubkey(), 0, 30 * M, 350_000);
    env.exec(&buyer, ix).unwrap();
    // $10.50 paid; the 1% fee of $0.105 accrues in the block's escrow and the sweep takes it to the treasury, a
    // tenth of it owed to the developer.
    assert_eq!(env.usdc_of(&buyer.pubkey()), 100 * USDC - 10_500_000);
    assert_eq!(env.usdc_of(&seller.pubkey()) - seller_before, 10_395_000);
    assert_eq!(env.balance(&env.treasury.clone()) - treasury_before, 0);
    env.sweep(&b);
    assert_eq!(env.balance(&env.treasury.clone()) - treasury_before, 105_000);
    let model: cusp::state::ModelEntry = env.load(&m.key);
    assert_eq!(model.dev_owed, 10_500 + 150_000, "resale share + a tenth of the $1.50 primary fee");
    assert_eq!(env.balance(&ata(&buyer.pubkey(), &b.claim_mint)), 30 * M);
    let blk = env.block(&b);
    assert_eq!((blk.resale_volume, blk.resale_usdc, blk.last_resale_price), (30 * M, 10_500_000, 350_000));
    // Only the seller cancels before settlement; the remainder comes back and the listing closes.
    let ix = env.ix_cancel_resale_by(&b, &buyer.pubkey(), &seller.pubkey(), 0, true);
    expect_err(env.exec(&buyer, ix), "WrongAccount");
    let ix = env.ix_cancel_resale(&b, &seller.pubkey(), 0);
    env.exec(&seller, ix).unwrap();
    assert_eq!(env.balance(&ata(&seller.pubkey(), &b.claim_mint)), 70 * M);
    assert!(!env.exists(&env.listing_key(&b, &seller.pubkey(), 0)));
}

#[test]
fn resale_closes_with_window() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let seller = env.wallet(100);
    let buyer = env.wallet(100);
    let b = sold_block(&mut env, &p, &m, &seller, 100 * M, 300_000);
    let ix = env.ix_list_resale(&b, &seller.pubkey(), 7, 10 * M, 300_000);
    env.exec(&seller, ix).unwrap();
    let end = env.block(&b).window_end;
    env.warp(end);
    let ix = env.ix_buy_resale(&b, &buyer.pubkey(), &seller.pubkey(), 7, M, 300_000);
    expect_err(env.exec(&buyer, ix), "WindowClosed");
    let ix = env.ix_list_resale(&b, &seller.pubkey(), 8, M, 300_000);
    expect_err(env.exec(&seller, ix), "WindowClosed");
    // Cancelling still works, so nothing is stuck.
    let ix = env.ix_cancel_resale(&b, &seller.pubkey(), 7);
    env.exec(&seller, ix).unwrap();
}

#[test]
fn settle_block_timing_and_refund_rules() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let b = sold_block(&mut env, &p, &m, &buyer, 100 * M, 300_000);
    let ix = env.ix_settle_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "WindowNotOver");
    let k = VoucherKey::new();
    let ix = env.ix_open_channel(&b, &buyer.pubkey(), 10 * M, k.pubkey());
    env.exec(&buyer, ix).unwrap();
    // Refunds only after settlement, and only for channels with misses.
    let ix = env.ix_claim_refund(&b, &buyer.pubkey());
    expect_err(env.exec(&buyer, ix), "WrongBlockState");
    let end = env.block(&b).window_end;
    env.warp(end + GRACE);
    let ix = env.ix_settle_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "WindowNotOver");
    env.warp(end + GRACE + 1);
    let ix = env.ix_settle_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    let ix = env.ix_settle_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "WrongBlockState");
    let ix = env.ix_claim_refund(&b, &buyer.pubkey());
    expect_err(env.exec(&buyer, ix), "NothingToRefund");
    // After settlement nothing else moves on the block.
    let ix = env.ix_report_miss(&env.attestor.pubkey(), &b, &env.channel_key(&b, &buyer.pubkey()), M);
    expect_err(env.exec(&env.attestor.insecure_clone(), ix), "WrongBlockState");
    expect_err(env.settle_voucher(&b, &env.channel_key(&b, &buyer.pubkey()), &k, M), "WrongBlockState");
    // Closing burns the expired claims in the channel.
    let ix = env.ix_close_channel(&b, &buyer.pubkey());
    env.exec(&buyer, ix).unwrap();
    assert_eq!(env.supply(&b.claim_mint), 90 * M, "only the channel's 10M are burned; wallet claims are just expired");
}

#[test]
fn slash_with_delivery_below_advance() {
    // 1,000M at $0.30, nothing delivered, everything called and missed: the 70% escrow cannot refund 100%, so the
    // bond pays the gap first and whatever is left as penalty.
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(110);
    let buyer = env.wallet(400);
    let b = sold_block(&mut env, &p, &m, &buyer, 1_000 * M, 300_000);
    let k = VoucherKey::new();
    let ix = env.ix_open_channel(&b, &buyer.pubkey(), 1_000 * M, k.pubkey());
    env.exec(&buyer, ix).unwrap();
    let ch = env.channel_key(&b, &buyer.pubkey());
    let ix = env.ix_report_miss(&env.attestor.pubkey(), &b, &ch, 1_000 * M);
    env.exec(&env.attestor.insecure_clone(), ix).unwrap();
    env.to_settle(&b);
    let ix = env.ix_settle_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    let blk = env.block(&b);
    // Bond $105 (35%): the $90 gap to a full refund, then $15 of the $150 penalty.
    assert_eq!(blk.bond_slashed, 105 * USDC, "the whole locked bond");
    assert_eq!((blk.refund_pool, blk.refund_part, blk.penalty_part), (315 * USDC, 300 * USDC, 15 * USDC));
    let prov = env.provider(&p.key);
    // $110 bond + $75 advance credited at sale - $105 slashed: the provider ends $30 below where it started (P-17).
    assert_eq!((prov.bond_total, prov.bond_locked, prov.blocks_slashed), (80 * USDC, 0, 1));
    assert_eq!(prov.score_bps, 2_500, "0% delivered");
    let before = env.usdc_of(&buyer.pubkey());
    let ix = env.ix_claim_refund(&b, &buyer.pubkey());
    env.exec(&buyer, ix).unwrap();
    assert_eq!(env.usdc_of(&buyer.pubkey()) - before, 315 * USDC);
    assert_eq!(env.balance(&b.escrow), 0);
}

#[test]
fn refund_is_pro_rata_across_channels() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let x = env.wallet(100);
    let y = env.wallet(100);
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    let sx = env.commit(&b, &x, 300_000, 50 * M, 15 * USDC);
    let sy = env.commit(&b, &y, 300_000, 50 * M, 15 * USDC);
    env.to_reveal(&b);
    env.reveal(&b, &x, 300_000, 50 * M, sx).unwrap();
    env.reveal(&b, &y, 300_000, 50 * M, sy).unwrap();
    env.to_clear(&b);
    env.clear(&b).unwrap();
    env.settle_bid(&b, &x.pubkey()).unwrap();
    env.settle_bid(&b, &y.pubkey()).unwrap();
    let att = env.attestor.insecure_clone();
    let (kx, ky) = (VoucherKey::new(), VoucherKey::new());
    for (w, k, used, missed) in [(&x, &kx, 30 * M, 10 * M), (&y, &ky, 20 * M, 30 * M)] {
        let ix = env.ix_open_channel(&b, &w.pubkey(), 50 * M, k.pubkey());
        env.exec(w, ix).unwrap();
        let ch = env.channel_key(&b, &w.pubkey());
        env.settle_voucher(&b, &ch, k, used).unwrap();
        let ix = env.ix_report_miss(&att.pubkey(), &b, &ch, missed);
        env.exec(&att, ix).unwrap();
    }
    env.to_settle(&b);
    let ix = env.ix_settle_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    // 40M missed = $12 refund + $6 penalty; X holds a quarter of the misses, Y three quarters.
    assert_eq!(env.block(&b).refund_pool, 18 * USDC);
    let (bx, by) = (env.usdc_of(&x.pubkey()), env.usdc_of(&y.pubkey()));
    let ix = env.ix_claim_refund(&b, &x.pubkey());
    env.exec(&x, ix).unwrap();
    let ix = env.ix_claim_refund(&b, &y.pubkey());
    env.exec(&y, ix).unwrap();
    assert_eq!(env.usdc_of(&x.pubkey()) - bx, 4_500_000);
    assert_eq!(env.usdc_of(&y.pubkey()) - by, 13_500_000);
}
