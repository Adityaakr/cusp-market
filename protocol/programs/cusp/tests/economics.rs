//! Program v1.1 economics and accounts: fees accrue per block and a permissionless sweep moves them (P-3); the
//! economics invariants and availability-scaled expiry (P-17); rent sponsors (P-9); events as CPI inner
//! instructions (P-10); the security.txt section (P-11).

mod common;

use {
    anchor_lang::prelude::Pubkey,
    common::*,
    cusp::{
        events::{AvailabilityAttested, BlockSettled, ChannelFunded, ChannelOpened, CloseRequested, ExpiryRedeemed, FeesSwept},
        math::bid_commitment,
        state::*,
    },
    solana_keypair::Keypair,
    solana_signer::Signer,
};

fn writable(ix: &anchor_lang::solana_program::instruction::Instruction, key: &Pubkey) -> bool {
    ix.accounts.iter().any(|a| a.pubkey == *key && a.is_writable)
}

fn mentions(ix: &anchor_lang::solana_program::instruction::Instruction, key: &Pubkey) -> bool {
    ix.accounts.iter().any(|a| a.pubkey == *key)
}

#[test]
fn trades_write_no_shared_account_and_a_sweep_moves_the_fees() {
    let mut env = Env::new();
    let m = env.model("m", 2_000);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let other = env.wallet(100);
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    let s = env.commit(&b, &buyer, 300_000, 100 * M, 30 * USDC);
    env.to_reveal(&b);
    env.reveal(&b, &buyer, 300_000, 100 * M, s).unwrap();
    env.to_clear(&b);
    // Clearing, resale and settlement take the config and model read-only and never the treasury.
    let (config, treasury) = (env.config, env.treasury);
    let clear = env.ix_clear_auction(&b);
    assert!(!writable(&clear, &config) && !writable(&clear, &m.key) && !mentions(&clear, &treasury));
    let buy = env.ix_buy_resale(&b, &other.pubkey(), &buyer.pubkey(), 0, M, 400_000);
    assert!(!writable(&buy, &config) && !writable(&buy, &m.key) && !mentions(&buy, &treasury));
    let settle = env.ix_settle_channel(&b, &env.channel_key(&b, &buyer.pubkey()), M);
    assert!(!writable(&settle, &config) && !mentions(&settle, &m.key) && !mentions(&settle, &treasury));
    let batch = env.ix_settle_batch(&b, &[]);
    assert!(!writable(&batch, &config) && !mentions(&batch, &m.key) && !mentions(&batch, &treasury));

    let cfg_before = env.config_account();
    env.clear(&b).unwrap();
    // $30 sold: the $1.50 fee waits in the block's escrow, a fifth of it for the developer.
    let blk = env.block(&b);
    assert_eq!((blk.fees_accrued, blk.dev_fees_accrued, blk.fees_swept), (1_500_000, 300_000, 0));
    assert_eq!(env.balance(&b.escrow), 21 * USDC + 1_500_000);
    assert_eq!(env.config_account().fees_collected, cfg_before.fees_collected);
    let model: ModelEntry = env.load(&m.key);
    assert_eq!((model.dev_owed, model.tokens_sold, model.blocks), (0, 0, 0));
    env.settle_bid(&b, &buyer.pubkey()).unwrap();
    let ix = env.ix_list_resale(&b, &buyer.pubkey(), 0, 10 * M, 400_000);
    env.exec(&buyer, ix).unwrap();
    env.exec(&other, buy).unwrap();
    assert_eq!(env.block(&b).fees_accrued, 1_500_000 + 4_000, "1% of the $0.40 resale");
    let (ch, k) = env.open(&b, &buyer, 50 * M);
    env.to_window(&b);
    env.settle_voucher(&b, &ch, &k, 20 * M).unwrap();

    // Anyone sweeps; a sweep with another block's model fails.
    let stranger = env.wallet(0);
    let m2 = env.model("m2", 0);
    let mut bad = env.ix_sweep_fees(&b);
    bad.accounts[0].pubkey = stranger.pubkey();
    for a in bad.accounts.iter_mut().filter(|a| a.pubkey == m.key) {
        a.pubkey = m2.key;
    }
    expect_err(env.exec(&stranger, bad), "WrongAccount");
    let mut ix = env.ix_sweep_fees(&b);
    ix.accounts[0].pubkey = stranger.pubkey();
    let meta = env.run_as(&stranger, ix.clone()).unwrap();
    let e = &events::<FeesSwept>(&meta)[0];
    assert_eq!((e.fees, e.dev_fees), (1_504_000, 300_800));
    assert_eq!(env.balance(&env.treasury.clone()), 1_504_000);
    let model: ModelEntry = env.load(&m.key);
    assert_eq!((model.dev_owed, model.dev_earned, model.tokens_sold, model.tokens_delivered, model.blocks), (300_800, 300_800, 100 * M, 20 * M, 1));
    let cfg = env.config_account();
    assert_eq!((cfg.fees_collected, cfg.dev_owed, cfg.blocks), (cfg_before.fees_collected + 1_504_000, 300_800, cfg_before.blocks + 1));
    // A second sweep moves nothing and counts nothing twice.
    let meta = env.run_as(&stranger, ix).unwrap();
    assert_eq!(events::<FeesSwept>(&meta)[0].fees, 0);
    let model: ModelEntry = env.load(&m.key);
    assert_eq!((model.tokens_sold, model.blocks), (100 * M, 1));
    assert_eq!(env.config_account().blocks, cfg_before.blocks + 1);
    // More delivery: the next sweep carries it over.
    env.settle_voucher(&b, &ch, &k, 30 * M).unwrap();
    assert!(env.block(&b).needs_sweep());
    env.sweep(&b);
    assert_eq!(env.load::<ModelEntry>(&m.key).tokens_delivered, 30 * M);
}

#[test]
fn economics_invariants_are_enforced() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    // Bond below advance less fee plus margin: 3,000 + 1,000 - 500 = 3,500 needed.
    let mut p = env.params();
    p.bond_bps = 3_499;
    let ix = env.ix_update_config(&admin.pubkey(), p);
    expect_err(env.exec(&admin, ix), "BondBelowAdvance");
    // A penalty that cannot reach the margin would let a full default pay when the bond is large.
    let mut p = env.params();
    p.penalty_bps = 499;
    let ix = env.ix_update_config(&admin.pubkey(), p);
    expect_err(env.exec(&admin, ix), "PenaltyBelowMargin");
    let mut p = env.params();
    p.penalty_bps = 500;
    p.bond_bps = 3_500;
    let ix = env.ix_update_config(&admin.pubkey(), p);
    env.exec(&admin, ix).unwrap();
    // The same rules hold at initialization.
    let mut fresh = Env::deployed();
    let mut p = default_params();
    p.advance_bps = 5_000;
    let ix = fresh.ix_init_config(&fresh.admin.pubkey(), fresh.admin.pubkey(), p);
    expect_err(fresh.exec(&fresh.admin.insecure_clone(), ix), "BondBelowAdvance");

    // Throughput floor: 30 days = 43,200 minutes; 1,000M at 150% cover needs 34,723 tokens a minute.
    let m = env.model("m", 0);
    let prov = env.provider_with_bond(1_000);
    let b = env.blk(&prov, &m.key, 0);
    let mut s = env.schedule(1_000 * M, 100_000);
    s.min_tpm = 34_722;
    let ix = env.ix_list_block(&b, s.clone());
    expect_err(env.exec(&prov.kp, ix), "ThroughputFloorTooLow");
    s.min_tpm = 34_723;
    let ix = env.ix_list_block(&b, s);
    env.exec(&prov.kp, ix).unwrap();
    assert_eq!(env.block(&b).min_tpm, 34_723);
}

#[test]
fn expired_escrow_follows_availability() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let holder = env.wallet(0);
    // $30 sale: $9 advance ($1.50 fee), $21 in escrow.
    let b = sold_block(&mut env, &p, &m, &buyer, 100 * M, 300_000);
    let (ch, k) = env.open(&b, &buyer, 50 * M);
    env.to_window(&b);
    env.settle_voucher(&b, &ch, &k, 40 * M).unwrap(); // $12 of delivery: $3 released past the advance
    // 30M of the unused claims change hands; 10M stay in the channel, 20M with the buyer.
    let ix = spl_token_transfer(&mut env, &b, &buyer, &holder, 30 * M);
    env.exec(&buyer, ix).unwrap();

    // The attestor records the provider's availability over the window: 60%.
    let att = env.attestor.insecure_clone();
    let mallory = env.wallet(0);
    let ix = env.ix_attest_availability(&mallory.pubkey(), &b, 6_000);
    expect_err(env.exec(&mallory, ix), "WrongAccount");
    let ix = env.ix_attest_availability(&att.pubkey(), &b, 10_001);
    expect_err(env.exec(&att, ix), "InvalidBps");
    let ix = env.ix_attest_availability(&att.pubkey(), &b, 6_000);
    let meta = env.run_as(&att, ix).unwrap();
    assert_eq!(events::<AvailabilityAttested>(&meta)[0].availability_bps, 6_000);
    assert!(env.block(&b).availability_attested);

    // Nothing to redeem before settlement.
    let ix = env.ix_redeem_expired(&b, &holder.pubkey(), M);
    expect_err(env.exec(&holder, ix), "WrongBlockState");
    env.to_settle(&b);
    let bond_before = env.provider(&p.key).bond_total;
    let ix = env.ix_settle_block(&b);
    let meta = env.run(&[ix]).unwrap();
    let e = &events::<BlockSettled>(&meta)[0];
    // $18 left in escrow for 60M expired claims: the provider gets 60%, the holders can claim the other $7.20.
    assert_eq!((e.expired, e.paid_to_provider, e.expiry_pool), (60 * M, 10_800_000, 7_200_000));
    assert_eq!(env.provider(&p.key).bond_total - bond_before, 10_800_000);
    let ix = env.ix_attest_availability(&att.pubkey(), &b, 10_000);
    expect_err(env.exec(&att, ix), "WrongBlockState");

    let ix = env.ix_redeem_expired(&b, &holder.pubkey(), 0);
    expect_err(env.exec(&holder, ix), "ZeroAmount");
    let ix = env.ix_redeem_expired(&b, &holder.pubkey(), 61 * M);
    expect_err(env.exec(&holder, ix), "RedeemExceedsExpired");
    let ix = env.ix_redeem_expired(&b, &holder.pubkey(), 30 * M);
    let meta = env.run_as(&holder, ix).unwrap();
    assert_eq!(events::<ExpiryRedeemed>(&meta)[0].amount, 3_600_000);
    assert_eq!((env.usdc_of(&holder.pubkey()), env.balance(&ata(&holder.pubkey(), &b.claim_mint))), (3_600_000, 0));
    // The channel's 10M come back to the owner on close, so they can be redeemed too.
    let ix = env.ix_close_channel(&b, &buyer.pubkey());
    env.exec(&buyer, ix).unwrap();
    assert_eq!(env.balance(&ata(&buyer.pubkey(), &b.claim_mint)), 30 * M);
    let before = env.usdc_of(&buyer.pubkey());
    let ix = env.ix_redeem_expired(&b, &buyer.pubkey(), 10 * M);
    env.exec(&buyer, ix).unwrap();
    assert_eq!(env.usdc_of(&buyer.pubkey()) - before, 1_200_000);

    // The block stays open while claims can still be redeemed.
    env.sweep(&b);
    let ix = env.ix_close_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "ExpiryClaimOpen");
    let settled_at = env.block(&b).settled_at;
    env.warp(settled_at + 30 * DAY);
    // After the claim window the unredeemed $2.40 goes to the treasury with the block's other dust.
    let treasury_before = env.balance(&env.treasury.clone());
    assert_eq!(env.balance(&b.escrow), 2_400_000);
    let ix = env.ix_close_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    assert_eq!(env.balance(&env.treasury.clone()) - treasury_before, 2_400_000);
    let ix = env.ix_redeem_expired(&b, &buyer.pubkey(), 10 * M);
    assert!(env.exec(&buyer, ix).is_err());
}

#[test]
fn fully_redeemed_expiry_lets_the_block_close_at_once() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let b = sold_block(&mut env, &p, &m, &buyer, 100 * M, 300_000);
    env.to_window(&b);
    let att = env.attestor.insecure_clone();
    let ix = env.ix_attest_availability(&att.pubkey(), &b, 0);
    env.exec(&att, ix).unwrap();
    env.to_settle(&b);
    let ix = env.ix_settle_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    // Unavailable all window: the provider keeps only the advance; the whole $21 is for the holders.
    assert_eq!(env.block(&b).expiry_pool, 21 * USDC);
    let ix = env.ix_redeem_expired(&b, &buyer.pubkey(), 100 * M);
    env.exec(&buyer, ix).unwrap();
    assert_eq!(env.usdc_of(&buyer.pubkey()), 100 * USDC - 30 * USDC + 21 * USDC);
    env.sweep(&b);
    let ix = env.ix_close_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
}

/// An SPL transfer of claim tokens between wallets (creating the recipient's account).
fn spl_token_transfer(env: &mut Env, b: &Blk, from: &Keypair, to: &Keypair, amount: u64) -> anchor_lang::solana_program::instruction::Instruction {
    env.create_ata(&to.pubkey(), &b.claim_mint);
    anchor_spl::token::spl_token::instruction::transfer(&token_program(), &ata(&from.pubkey(), &b.claim_mint), &ata(&to.pubkey(), &b.claim_mint), &from.pubkey(), &[], amount)
        .unwrap()
}

#[test]
fn sponsors_pay_rent_and_get_it_back() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let user = env.wallet(100);
    let sponsor = env.wallet(0);
    let b = env.list(&p, &m.key, 100 * M, 300_000);
    // The app pays for the bid account and the user's claim account; the claim account exists from commit on.
    let salt = [7u8; 32];
    let c = bid_commitment(&b.key, &user.pubkey(), 300_000, 50 * M, &salt);
    let ix = env.ix_commit_bid_paid(&b, &sponsor.pubkey(), &user.pubkey(), c, 15 * USDC);
    let user_sol = env.svm.get_balance(&user.pubkey()).unwrap();
    send(&mut env.svm, &sponsor, &[&sponsor, &user], &[ix]).unwrap();
    assert_eq!(env.svm.get_balance(&user.pubkey()).unwrap(), user_sol, "the user paid no lamports");
    let bid: Bid = env.load(&pda(&[Bid::SEED, b.key.as_ref(), user.pubkey().as_ref()]));
    assert_eq!(bid.rent_payer, sponsor.pubkey());
    assert!(env.exists(&ata(&user.pubkey(), &b.claim_mint)));
    env.to_reveal(&b);
    env.reveal(&b, &user, 300_000, 50 * M, salt).unwrap();
    env.to_clear(&b);
    env.clear(&b).unwrap();
    // Settling the bid returns its rent to the sponsor, and only there.
    let mut bad = env.ix_settle_bid(&b, &user.pubkey());
    for a in bad.accounts.iter_mut().filter(|a| a.pubkey == sponsor.pubkey()) {
        a.pubkey = user.pubkey();
    }
    expect_err(env.exec(&env.admin.insecure_clone(), bad), "WrongAccount");
    let before = env.svm.get_balance(&sponsor.pubkey()).unwrap();
    env.settle_bid(&b, &user.pubkey()).unwrap();
    assert!(env.svm.get_balance(&sponsor.pubkey()).unwrap() > before);

    // Channels: the sponsor pays, the owner signs; closing refunds the sponsor.
    let k = VoucherKey::new();
    let ix = env.ix_open_channel_with(&b, &sponsor.pubkey(), &user.pubkey(), 50 * M, k.pubkey(), open_policy());
    send(&mut env.svm, &sponsor, &[&sponsor, &user], &[ix]).unwrap();
    let ch = env.channel_key(&b, &user.pubkey());
    assert_eq!(env.load::<Channel>(&ch).rent_payer, sponsor.pubkey());
    let ix = env.ix_request_close(&b, &user.pubkey());
    env.exec(&user, ix).unwrap();
    let t = env.now() + 3_601;
    env.warp(t);
    let before = env.svm.get_balance(&sponsor.pubkey()).unwrap();
    let ix = env.ix_close_channel(&b, &user.pubkey());
    env.exec(&user, ix).unwrap();
    assert!(env.svm.get_balance(&sponsor.pubkey()).unwrap() > before);
    // Resale listings too.
    let mut ix = env.ix_list_resale(&b, &user.pubkey(), 0, M, 300_000);
    ix.accounts[0].pubkey = sponsor.pubkey();
    send(&mut env.svm, &sponsor, &[&sponsor, &user], &[ix]).unwrap();
    assert_eq!(env.load::<Listing>(&env.listing_key(&b, &user.pubkey(), 0)).rent_payer, sponsor.pubkey());
    let before = env.svm.get_balance(&sponsor.pubkey()).unwrap();
    let ix = env.ix_cancel_resale(&b, &user.pubkey(), 0);
    env.exec(&user, ix).unwrap();
    assert!(env.svm.get_balance(&sponsor.pubkey()).unwrap() > before);
}

#[test]
fn events_are_cpi_inner_instructions() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let b = sold_block(&mut env, &p, &m, &buyer, 100 * M, 300_000);
    let k = VoucherKey::new();
    let ix = env.ix_open_channel(&b, &buyer.pubkey(), 40 * M, k.pubkey());
    let meta = env.run_as(&buyer, ix).unwrap();
    let ch = env.channel_key(&b, &buyer.pubkey());
    assert_eq!(events::<ChannelOpened>(&meta)[0].deposited, 40 * M);
    // Nothing is logged with emit!, so log truncation cannot drop an event.
    assert!(!meta.logs.iter().any(|l| l.starts_with("Program data:")), "{:?}", meta.logs);
    let ix = env.ix_fund_channel(&b, &buyer.pubkey(), 10 * M);
    let meta = env.run_as(&buyer, ix).unwrap();
    let e = &events::<ChannelFunded>(&meta)[0];
    assert_eq!((e.channel, e.amount, e.deposited), (ch, 10 * M, 50 * M));
    let ix = env.ix_request_close(&b, &buyer.pubkey());
    let meta = env.run_as(&buyer, ix).unwrap();
    let e = &events::<CloseRequested>(&meta)[0];
    assert_eq!((e.channel, e.block, e.requested_at), (ch, b.key, env.now()));
    // The event CPI only accepts the program's own event authority.
    let mut ix = env.ix_fund_channel(&b, &buyer.pubkey(), M);
    let n = ix.accounts.len();
    ix.accounts[n - 2].pubkey = Keypair::new().pubkey();
    assert!(env.exec(&buyer, ix).is_err());
}

#[test]
fn security_txt_is_in_the_binary() {
    let so = include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/cusp.so"));
    let find = |needle: &[u8]| so.windows(needle.len()).any(|w| w == needle);
    assert!(find(b"=======BEGIN SECURITY.TXT V1=======\0"));
    assert!(find(b"=======END SECURITY.TXT V1=======\0"));
    assert!(find(b".security.txt\0"), "explorers look for the .security.txt section");
    assert!(find(b"name\0CUSP\0"));
}
