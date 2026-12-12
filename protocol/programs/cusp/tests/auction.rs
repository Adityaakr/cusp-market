//! list_block, commit_bid, reveal_bid, clear_auction, settle_bid, cancel_block: success and failure paths.

mod common;

use {
    common::*,
    cusp::{math::bid_commitment, state::*},
    solana_keypair::Keypair,
    solana_signer::Signer,
};

fn setup() -> (Env, Model, Prov) {
    let mut env = Env::new();
    let m = env.model("llama-3.1-8b-instruct", 1_000);
    let p = env.provider_with_bond(100);
    (env, m, p)
}

#[test]
fn list_block_checks() {
    let (mut env, m, p) = setup();
    // Wrong block id.
    let b = env.blk(&p, &m.key, 1);
    let ix = env.ix_list_block(&b, env.schedule(10 * M, 300_000));
    expect_err(env.exec(&p.kp, ix), "WrongBlockId");
    // Schedule out of order.
    let b = env.blk(&p, &m.key, 0);
    let mut s = env.schedule(10 * M, 300_000);
    s.window_end = s.window_start;
    let ix = env.ix_list_block(&b, s);
    expect_err(env.exec(&p.kp, ix), "InvalidSchedule");
    // Bond at the reserve exceeds the free bond: 2,000M x $0.30 = $600, 35% = $210 > $100.
    let ix = env.ix_list_block(&b, env.schedule(2_000 * M, 300_000));
    expect_err(env.exec(&p.kp, ix), "InsufficientBond");
    // Someone else cannot list on the provider's account.
    let mallory = env.wallet(10);
    let mut fake = b;
    fake.authority = mallory.pubkey();
    let ix = env.ix_list_block(&fake, env.schedule(10 * M, 300_000));
    assert!(env.exec(&mallory, ix).is_err());
    // A valid listing locks the bond at the reserve.
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    assert_eq!(env.block(&b).bond_locked, 10_500_000);
    assert_eq!(env.provider(&p.key).bond_locked, 10_500_000);
    assert_eq!(env.provider(&p.key).next_block_id, 1);
}

#[test]
fn commit_and_reveal_failures() {
    let (mut env, m, p) = setup();
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    let alice = env.wallet(100);
    // Zero deposit, and deposits below the protocol minimum.
    let ix = env.ix_commit_bid(&b, &alice.pubkey(), [0; 32], 0);
    expect_err(env.exec(&alice, ix), "ZeroAmount");
    let ix = env.ix_commit_bid(&b, &alice.pubkey(), [0; 32], MIN_BID_DEPOSIT - 1);
    expect_err(env.exec(&alice, ix), "DepositBelowMinimum");
    let salt = env.commit(&b, &alice, 300_000, 50 * M, 20 * USDC);
    // One bid per bidder per block.
    let ix = env.ix_commit_bid(&b, &alice.pubkey(), [1; 32], USDC);
    assert!(env.exec(&alice, ix).is_err());
    // Reveal before the commit phase ends.
    expect_err(env.reveal(&b, &alice, 300_000, 50 * M, salt), "RevealNotOpen");
    env.to_reveal(&b);
    // Commit after the commit phase.
    let late = env.wallet(100);
    let ix = env.ix_commit_bid(&b, &late.pubkey(), [2; 32], USDC);
    expect_err(env.exec(&late, ix), "CommitClosed");
    // Wrong salt, price or quantity.
    expect_err(env.reveal(&b, &alice, 300_000, 50 * M, [0; 32]), "CommitmentMismatch");
    expect_err(env.reveal(&b, &alice, 310_000, 50 * M, salt), "CommitmentMismatch");
    env.reveal(&b, &alice, 300_000, 50 * M, salt).unwrap();
    expect_err(env.reveal(&b, &alice, 300_000, 50 * M, salt), "AlreadyRevealed");
    assert_eq!(env.block(&b).bids_revealed, 1);
}

#[test]
fn reveal_validates_bid() {
    let (mut env, m, p) = setup();
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    let low = env.wallet(100);
    let poor = env.wallet(100);
    let big = env.wallet(100);
    let s_low = env.commit(&b, &low, 200_000, 10 * M, 10 * USDC);
    let s_poor = env.commit(&b, &poor, 300_000, 50 * M, 10 * USDC); // needs $15
    let s_big = env.commit(&b, &big, 300_000, 101 * M, 50 * USDC);
    env.to_reveal(&b);
    expect_err(env.reveal(&b, &low, 200_000, 10 * M, s_low), "BelowReserve");
    expect_err(env.reveal(&b, &poor, 300_000, 50 * M, s_poor), "InsufficientDeposit");
    expect_err(env.reveal(&b, &big, 300_000, 101 * M, s_big), "InvalidQuantity");
}

#[test]
fn late_reveal_fails_and_is_refunded_in_full() {
    let (mut env, m, p) = setup();
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    let on_time = env.wallet(100);
    let late = env.wallet(100);
    let s1 = env.commit(&b, &on_time, 300_000, 60 * M, 18 * USDC);
    let s2 = env.commit(&b, &late, 500_000, 40 * M, 20 * USDC);
    env.to_reveal(&b);
    env.reveal(&b, &on_time, 300_000, 60 * M, s1).unwrap();
    env.to_clear(&b);
    // The reveal phase is over: a late reveal fails even with the right salt.
    expect_err(env.reveal(&b, &late, 500_000, 40 * M, s2), "RevealClosed");
    env.clear(&b).unwrap();
    let blk = env.block(&b);
    assert_eq!((blk.sold, blk.clearing_price), (60 * M, 300_000), "the unrevealed bid takes no part");
    env.settle_bid(&b, &late.pubkey()).unwrap();
    assert_eq!(env.usdc_of(&late.pubkey()), 100 * USDC, "late revealer refunded in full");
    assert_eq!(env.balance(&ata(&late.pubkey(), &b.claim_mint)), 0);
    env.settle_bid(&b, &on_time.pubkey()).unwrap();
    assert_eq!(env.balance(&ata(&on_time.pubkey(), &b.claim_mint)), 60 * M);
    // A bid settles once: the account is closed.
    assert!(env.settle_bid(&b, &on_time.pubkey()).is_err());
}

#[test]
fn clear_timing_and_partial_fill() {
    let (mut env, m, p) = setup();
    let b = env.list(&p, &m.key, 100 * M, 250_000);
    let w = [env.wallet(100), env.wallet(100), env.wallet(100)];
    let s0 = env.commit(&b, &w[0], 400_000, 50 * M, 20 * USDC);
    let s1 = env.commit(&b, &w[1], 300_000, 80 * M, 24 * USDC);
    let s2 = env.commit(&b, &w[2], 260_000, 30 * M, 8 * USDC);
    env.to_reveal(&b);
    env.reveal(&b, &w[0], 400_000, 50 * M, s0).unwrap();
    env.reveal(&b, &w[1], 300_000, 80 * M, s1).unwrap();
    env.reveal(&b, &w[2], 260_000, 30 * M, s2).unwrap();
    expect_err(env.clear(&b), "AuctionNotOver");
    env.to_clear(&b);
    // Settling before clearing is not possible.
    expect_err(env.settle_bid(&b, &w[0].pubkey()), "WrongBlockState");
    env.clear(&b).unwrap();
    expect_err(env.clear(&b), "WrongBlockState");
    let blk = env.block(&b);
    // 50M at $0.40 fill, then 50M of the 80M at $0.30: the marginal price is the clearing price.
    assert_eq!((blk.sold, blk.clearing_price, blk.proceeds), (100 * M, 300_000, 30 * USDC));
    for k in &w {
        env.settle_bid(&b, &k.pubkey()).unwrap();
    }
    assert_eq!(env.balance(&ata(&w[0].pubkey(), &b.claim_mint)), 50 * M);
    assert_eq!(env.balance(&ata(&w[1].pubkey(), &b.claim_mint)), 50 * M);
    assert_eq!(env.usdc_of(&w[0].pubkey()), 85 * USDC, "pays the clearing price, not its bid");
    assert_eq!(env.usdc_of(&w[1].pubkey()), 85 * USDC);
    assert_eq!(env.usdc_of(&w[2].pubkey()), 100 * USDC);
    // $21 held against delivery plus the $1.50 primary fee, which accrues in the escrow until swept (P-3).
    assert_eq!(env.balance(&b.escrow), 22_500_000);
    let blk = env.block(&b);
    assert_eq!((blk.fees_accrued, blk.fees_swept), (1_500_000, 0));
    env.sweep(&b);
    assert_eq!(env.balance(&b.escrow), 21 * USDC);
    assert_eq!(env.balance(&env.treasury.clone()), 1_500_000);
}

#[test]
fn undersubscribed_block_resizes_bond() {
    let (mut env, m, p) = setup();
    let b = env.list(&p, &m.key, 1_000 * M, 250_000);
    assert_eq!(env.provider(&p.key).bond_locked, 87_500_000);
    let w = env.wallet(100);
    let s = env.commit(&b, &w, 250_000, 200 * M, 50 * USDC);
    env.to_reveal(&b);
    env.reveal(&b, &w, 250_000, 200 * M, s).unwrap();
    env.to_clear(&b);
    env.clear(&b).unwrap();
    let blk = env.block(&b);
    assert_eq!((blk.sold, blk.proceeds, blk.bond_locked), (200 * M, 50 * USDC, 17_500_000));
    assert_eq!(env.provider(&p.key).bond_locked, 17_500_000, "excess bond unlocked");
}

#[test]
fn provider_cannot_back_out_of_a_sale() {
    // Fixed: clearing used to fail with InsufficientBond when proceeds beat the reserve, so a provider who saw the
    // revealed bids could withdraw its free bond and let the auction lapse. Now the advance is credited to the vault
    // first and locked as bond, so clearing always goes through.
    let (mut env, m, p) = setup();
    // Reserve $0.10: lock $35 of the $100 bond. Bids clear at $0.20, so proceeds of $200 need a $70 bond.
    let b = env.list(&p, &m.key, 1_000 * M, 100_000);
    let w = env.wallet(2_000);
    let s = env.commit(&b, &w, 200_000, 1_000 * M, 200 * USDC);
    env.to_reveal(&b);
    env.reveal(&b, &w, 200_000, 1_000 * M, s).unwrap();
    env.to_clear(&b);
    let ix = env.ix_withdraw_bond(&p, 65 * USDC);
    env.exec(&p.kp, ix).unwrap();
    env.clear(&b).unwrap();
    let (blk, prov) = (env.block(&b), env.provider(&p.key));
    assert_eq!(blk.state, BlockState::Cleared);
    assert_eq!((blk.bond_locked, blk.bond_shortfall), (70 * USDC, 0));
    // $35 left + $50 advance credited ($60 less the $10 fee); $70 of it locked.
    assert_eq!((prov.bond_total, prov.bond_locked, prov.earned), (85 * USDC, 70 * USDC, 50 * USDC));
}

#[test]
fn clear_records_bond_shortfall() {
    // With a bond requirement above the advance, clearing still succeeds and records what could not be locked.
    let mut env = Env::new();
    let mut params = env.params();
    params.bond_bps = 5_000;
    let ix = env.ix_update_config(&env.admin.pubkey(), params);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let b = env.list(&p, &m.key, 1_000 * M, 100_000);
    assert_eq!(env.block(&b).bond_locked, 50 * USDC);
    let w = env.wallet(2_000);
    let s = env.commit(&b, &w, 1_000_000, 1_000 * M, 1_000 * USDC);
    env.to_reveal(&b);
    env.reveal(&b, &w, 1_000_000, 1_000 * M, s).unwrap();
    env.to_clear(&b);
    env.clear(&b).unwrap();
    // Needs $500; $50 locked + ($50 free + $250 advance) = $350, short $150.
    let blk = env.block(&b);
    assert_eq!((blk.bond_locked, blk.bond_shortfall), (350 * USDC, 150 * USDC));
    assert_eq!(env.provider(&p.key).free_bond(), 0);
}

#[test]
fn nothing_revealed_cancels_on_clear() {
    let (mut env, m, p) = setup();
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    let w = env.wallet(100);
    env.commit(&b, &w, 300_000, 10 * M, 3 * USDC);
    env.to_clear(&b);
    env.clear(&b).unwrap();
    assert_eq!(env.block(&b).state, BlockState::Cancelled);
    assert_eq!(env.provider(&p.key).bond_locked, 0);
    env.settle_bid(&b, &w.pubkey()).unwrap();
    assert_eq!(env.usdc_of(&w.pubkey()), 100 * USDC);
}

#[test]
fn cancel_rules() {
    let (mut env, m, p) = setup();
    // The provider can withdraw a block with no bids.
    let b0 = env.list(&p, &m.key, 10 * M, 300_000);
    let stranger = env.wallet(10);
    let ix = env.ix_cancel_block(&b0, &stranger.pubkey());
    expect_err(env.exec(&stranger, ix), "CannotCancel");
    let ix = env.ix_cancel_block(&b0, &p.kp.pubkey());
    env.exec(&p.kp, ix).unwrap();
    assert_eq!(env.block(&b0).state, BlockState::Cancelled);

    // Once someone has bid, only the clearing deadline lets anyone cancel.
    let b1 = env.list(&p, &m.key, 10 * M, 300_000);
    let w = env.wallet(100);
    let s = env.commit(&b1, &w, 300_000, 10 * M, 3 * USDC);
    let ix = env.ix_cancel_block(&b1, &p.kp.pubkey());
    expect_err(env.exec(&p.kp, ix), "CannotCancel");
    env.to_reveal(&b1);
    env.reveal(&b1, &w, 300_000, 10 * M, s).unwrap();
    let deadline = env.block(&b1).reveal_end + GRACE + 1;
    env.warp(deadline);
    expect_err(env.clear(&b1), "ClearDeadlinePassed");
    let ix = env.ix_cancel_block(&b1, &stranger.pubkey());
    env.exec(&stranger, ix).unwrap();
    assert_eq!(env.provider(&p.key).bond_locked, 0);
    assert_eq!(env.provider(&p.key).blocks_cancelled, 2);
    env.settle_bid(&b1, &w.pubkey()).unwrap();
    assert_eq!(env.usdc_of(&w.pubkey()), 100 * USDC);
}

#[test]
fn bid_cap() {
    let (mut env, m, p) = setup();
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    for _ in 0..MAX_BIDS {
        let w = env.wallet(1);
        let ix = env.ix_commit_bid(&b, &w.pubkey(), [3; 32], USDC);
        env.exec(&w, ix).unwrap();
    }
    let w = env.wallet(1);
    let ix = env.ix_commit_bid(&b, &w.pubkey(), [3; 32], USDC);
    expect_err(env.exec(&w, ix), "TooManyBids");
}

#[test]
fn commitment_binds_bidder() {
    // A commitment copied from another bidder does not reveal for the copier.
    let (mut env, m, p) = setup();
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    let honest = env.wallet(100);
    let copier = env.wallet(100);
    let salt = [5u8; 32];
    let c = bid_commitment(&b.key, &honest.pubkey(), 300_000, 10 * M, &salt);
    let ix = env.ix_commit_bid(&b, &copier.pubkey(), c, 3 * USDC);
    env.exec(&copier, ix).unwrap();
    env.to_reveal(&b);
    expect_err(env.reveal(&b, &copier, 300_000, 10 * M, salt), "CommitmentMismatch");
    let _ = Keypair::new();
}
