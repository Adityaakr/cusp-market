//! The product doc's worked example, on chain: a 1,000M-token block clears at $0.30 per 1M tokens, buyer A buys
//! 600M, uses 450M and resells 150M at $0.33, and the provider misses 100M tokens and is slashed.

mod common;

use {
    common::*,
    cusp::{state::*, AttestationInput},
    solana_signer::Signer,
};

#[test]
fn worked_example_end_to_end() {
    let mut env = Env::new();
    let m = env.model("llama-3.1-8b-instruct", 2_000);
    let p = env.provider_with_bond(100);
    let a = env.wallet(1_000);
    let b_ = env.wallet(1_000);
    let c = env.wallet(1_000);
    let d = env.wallet(1_000);

    // List at a $0.25 reserve: the bond locked at listing is 35% of the reserve value.
    let b = env.list(&p, &m.key, 1_000 * M, 250_000);
    assert_eq!(env.provider(&p.key).bond_locked, 87_500_000);

    // Sealed bids. C bids below the eventual clearing price and loses.
    let sa = env.commit(&b, &a, 320_000, 600 * M, 192 * USDC);
    let sb = env.commit(&b, &b_, 300_000, 400 * M, 120 * USDC);
    let sc = env.commit(&b, &c, 280_000, 300 * M, 100 * USDC);
    env.to_reveal(&b);
    env.reveal(&b, &a, 320_000, 600 * M, sa).unwrap();
    env.reveal(&b, &b_, 300_000, 400 * M, sb).unwrap();
    env.reveal(&b, &c, 280_000, 300 * M, sc).unwrap();
    env.to_clear(&b);
    env.clear(&b).unwrap();

    let blk = env.block(&b);
    assert_eq!(blk.state, BlockState::Cleared);
    assert_eq!(blk.clearing_price, 300_000, "one uniform clearing price");
    assert_eq!(blk.sold, 1_000 * M);
    assert_eq!(blk.proceeds, 300 * USDC);
    assert_eq!(blk.advance_paid, 90 * USDC);
    assert_eq!(blk.fee_paid, 15 * USDC);
    assert_eq!(blk.bond_locked, 105 * USDC, "bond resized to 35% of proceeds");
    // Advance at sale: $90, of which the $15 primary fee goes to CUSP (20% of it owed to the model developer). The
    // provider's $75 is credited to its vault as free bond (pull payment).
    assert_eq!(env.provider(&p.key).earned, 75 * USDC);
    assert_eq!(env.provider(&p.key).bond_total, 175 * USDC);
    // The fee accrues in the block's escrow; clearing writes nothing shared (P-3). A sweep moves it and the
    // counters to the treasury, config and model.
    assert_eq!((env.balance(&env.treasury.clone()), blk.fees_accrued, blk.dev_fees_accrued), (0, 15 * USDC, 3 * USDC));
    assert_eq!(env.load::<ModelEntry>(&m.key).dev_owed, 0);
    env.sweep(&b);
    assert_eq!(env.balance(&env.treasury.clone()), 15 * USDC);
    let model: ModelEntry = env.load(&m.key);
    assert_eq!(model.dev_owed, 3 * USDC);

    for w in [&a, &b_, &c] {
        env.settle_bid(&b, &w.pubkey()).unwrap();
    }
    assert_eq!(env.balance(&ata(&a.pubkey(), &b.claim_mint)), 600 * M);
    assert_eq!(env.balance(&ata(&b_.pubkey(), &b.claim_mint)), 400 * M);
    assert_eq!(env.balance(&ata(&c.pubkey(), &b.claim_mint)), 0);
    assert_eq!(env.usdc_of(&a.pubkey()), 1_000 * USDC - 180 * USDC, "A pays $180 for 600M");
    assert_eq!(env.usdc_of(&c.pubkey()), 1_000 * USDC, "loser refunded in full");
    assert_eq!(env.balance(&b.escrow), 210 * USDC, "70% held in escrow");

    // A redeems 450M through a channel, settled in two voucher batches signed by A's agent session key.
    let ka = VoucherKey::new();
    let ix = env.ix_open_channel(&b, &a.pubkey(), 450 * M, ka.pubkey());
    env.exec(&a, ix).unwrap();
    let cha = env.channel_key(&b, &a.pubkey());
    env.settle_voucher(&b, &cha, &ka, 200 * M).unwrap();
    assert_eq!(env.block(&b).escrow_released, 0, "first $90 of delivery is covered by the advance");
    env.settle_voucher(&b, &cha, &ka, 450 * M).unwrap();
    assert_eq!(env.block(&b).escrow_released, 45 * USDC);

    // A resells its unused 150M at $0.33 to D.
    let ix = env.ix_list_resale(&b, &a.pubkey(), 0, 150 * M, 330_000);
    env.exec(&a, ix).unwrap();
    let ix = env.ix_buy_resale(&b, &d.pubkey(), &a.pubkey(), 0, 150 * M, 330_000);
    env.exec(&d, ix).unwrap();
    assert_eq!(env.usdc_of(&a.pubkey()), 820 * USDC + 49_005_000, "A receives $49.005 after the 1% fee");
    let a_net_cost = 1_000 * USDC - env.usdc_of(&a.pubkey());
    assert_eq!(a_net_cost, 130_995_000, "A's net cost is $130.995 for 450M used");
    // The empty listing closes and returns its rent to A.
    let ix = env.ix_cancel_resale(&b, &a.pubkey(), 0);
    env.exec(&a, ix).unwrap();

    // B uses all 400M; D uses 50M, then the provider fails to serve D's next 100M.
    let kb = VoucherKey::new();
    let ix = env.ix_open_channel(&b, &b_.pubkey(), 400 * M, kb.pubkey());
    env.exec(&b_, ix).unwrap();
    let chb = env.channel_key(&b, &b_.pubkey());
    env.settle_voucher(&b, &chb, &kb, 400 * M).unwrap();
    let kd = VoucherKey::new();
    let ix = env.ix_open_channel(&b, &d.pubkey(), 150 * M, kd.pubkey());
    env.exec(&d, ix).unwrap();
    let chd = env.channel_key(&b, &d.pubkey());
    env.settle_voucher(&b, &chd, &kd, 50 * M).unwrap();
    let ix = env.ix_report_miss(&env.attestor.pubkey(), &b, &chd, 100 * M);
    env.exec(&env.attestor.insecure_clone(), ix).unwrap();

    let blk = env.block(&b);
    assert_eq!((blk.delivered, blk.missed), (900 * M, 100 * M));
    assert_eq!(blk.escrow_released, 180 * USDC);

    // Window ends; settlement refunds the 100M at $0.30 from escrow and slashes a 50% penalty from the bond.
    env.to_settle(&b);
    let ix = env.ix_settle_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    let blk = env.block(&b);
    assert_eq!(blk.state, BlockState::Settled);
    assert_eq!(blk.refund_part, 30 * USDC);
    assert_eq!(blk.penalty_part, 15 * USDC);
    assert_eq!(blk.bond_slashed, 15 * USDC);
    let prov = env.provider(&p.key);
    assert_eq!(prov.earned, 255 * USDC, "75 at sale + 180 released on delivery");
    assert_eq!(prov.bond_total, 100 * USDC + 255 * USDC - 15 * USDC, "bond + earnings - penalty");
    assert_eq!(prov.bond_locked, 0);
    assert_eq!(prov.blocks_slashed, 1);
    // Everything is free now; the provider pulls it out.
    let before = env.usdc_of(&p.kp.pubkey());
    let ix = env.ix_withdraw_bond(&p, 340 * USDC);
    env.exec(&p.kp, ix).unwrap();
    assert_eq!(env.usdc_of(&p.kp.pubkey()) - before, 340 * USDC);

    let d_before = env.usdc_of(&d.pubkey());
    let ix = env.ix_claim_refund(&b, &d.pubkey());
    env.exec(&d, ix).unwrap();
    assert_eq!(env.usdc_of(&d.pubkey()) - d_before, 45 * USDC, "$30 refund + $15 penalty");
    let ix = env.ix_claim_refund(&b, &d.pubkey());
    expect_err(env.exec(&d, ix), "RefundAlreadyPaid");

    // Fees: primary $15 + resale $0.495, a fifth of each owed to the model developer, who claims it (anyone can
    // crank the claim; it can only pay the developer).
    env.sweep(&b);
    assert_eq!(env.balance(&env.treasury.clone()), 15 * USDC + 495_000);
    let model: ModelEntry = env.load(&m.key);
    assert_eq!((model.dev_earned, model.dev_owed), (3_099_000, 3_099_000));
    assert_eq!(model.tokens_delivered, 900 * M);
    let ix = env.ix_claim_dev_fees(&m.key, &m.dev_usdc);
    env.exec(&d, ix).unwrap();
    assert_eq!(env.balance(&m.dev_usdc), 3_099_000);
    assert_eq!(env.balance(&env.treasury.clone()), 12 * USDC + 396_000);
    let cfg: Config = env.load(&env.config.clone());
    assert_eq!(cfg.dev_owed, 0);

    // Channels close after settlement; D's missed tokens are burned.
    for w in [&a, &b_, &d] {
        let ix = env.ix_close_channel(&b, &w.pubkey());
        env.exec(w, ix).unwrap();
    }
    assert!(!env.exists(&chd));
    assert_eq!(env.supply(&b.claim_mint), 0, "every claim was redeemed, missed or burned");

    // Nothing depends on the block any more: its accounts close and the rent goes back to the provider.
    let rent_before = env.svm.get_balance(&p.kp.pubkey()).unwrap();
    let ix = env.ix_close_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    assert!(!env.exists(&b.key) && !env.exists(&b.book) && !env.exists(&b.escrow));
    assert!(env.svm.get_balance(&p.kp.pubkey()).unwrap() > rent_before);

    // Score: 90% delivered, other components neutral until attested.
    assert_eq!(env.provider(&p.key).score_bps, 7_000);
    let ix = env.ix_attest(
        &env.attestor.pubkey(),
        &p.key,
        AttestationInput { latency_ms_sum: 1_200, latency_samples: 4, latency_ms_max: 450, probes_ok: 9, probes_total: 10, spot_passed: 3, spot_failed: 1, evidence: [1; 32] },
    );
    env.exec(&env.attestor.insecure_clone(), ix).unwrap();
    assert_eq!(env.provider(&p.key).score_bps, 8_800);
}

#[test]
fn unused_claims_expire_to_provider() {
    let mut env = Env::new();
    let m = env.model("qwen-2.5-7b", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(1_000);
    let b = sold_block(&mut env, &p, &m, &buyer, 100 * M, 400_000);
    // $40 sale: $12 advance less $2 fee = $10 at sale.
    assert_eq!(env.provider(&p.key).earned, 10 * USDC);
    let k = VoucherKey::new();
    let ix = env.ix_open_channel(&b, &buyer.pubkey(), 60 * M, k.pubkey());
    env.exec(&buyer, ix).unwrap();
    let ch = env.channel_key(&b, &buyer.pubkey());
    env.settle_voucher(&b, &ch, &k, 60 * M).unwrap();
    env.to_settle(&b);
    let ix = env.ix_settle_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    let blk = env.block(&b);
    assert_eq!(blk.expired, 40 * M);
    assert_eq!(blk.bond_slashed, 0);
    // Nothing missed: the provider keeps the whole sale less the fee, and its bond.
    assert_eq!(env.provider(&p.key).earned, 38 * USDC);
    assert_eq!(env.provider(&p.key).bond_total, 138 * USDC);
    assert_eq!(env.balance(&b.escrow), 0);
    // The 40M left in the buyer's wallet are worthless now; the channel closes cleanly.
    let ix = env.ix_close_channel(&b, &buyer.pubkey());
    env.exec(&buyer, ix).unwrap();
}
