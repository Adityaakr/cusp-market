//! init_config, update_config, propose_admin, accept_admin, set_paused, withdraw_treasury and close_block: the
//! mainnet-readiness fixes, each with the attack or failure it closes.

mod common;

use {
    anchor_lang::prelude::Pubkey,
    common::*,
    cusp::state::*,
    solana_keypair::Keypair,
    solana_signer::Signer,
};

#[test]
fn only_the_upgrade_authority_can_initialize() {
    // Fixed: the first signer of init_config used to become admin, so anyone watching the deploy could front-run it.
    let mut env = Env::deployed();
    let attacker = env.wallet(0);
    let params = env.params();
    let ix = env.ix_init_config(&attacker.pubkey(), attacker.pubkey(), params.clone());
    expect_err(env.exec(&attacker, ix), "NotUpgradeAuthority");

    // A look-alike ProgramData account naming the attacker is rejected: it is not this program's.
    let real = env.svm.get_account(&program_data_address()).unwrap();
    let mut fake = real.clone();
    fake.data[13..45].copy_from_slice(attacker.pubkey().as_ref());
    let fake_key = Pubkey::new_unique();
    env.svm.set_account(fake_key, fake).unwrap();
    let mut ix = env.ix_init_config(&attacker.pubkey(), attacker.pubkey(), params.clone());
    ix.accounts[2].pubkey = fake_key;
    expect_err(env.exec(&attacker, ix), "WrongAccount");

    // An immutable program (no upgrade authority) cannot be initialized by anyone.
    env.set_upgrade_authority(None);
    let ix = env.ix_init_config(&env.admin.pubkey(), env.admin.pubkey(), params.clone());
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "NotUpgradeAuthority");
    let authority = env.admin.pubkey();
    env.set_upgrade_authority(Some(authority));

    // The settlement mint must have USDC's 6 decimals.
    let usdc = env.usdc;
    env.usdc = env.create_mint(9);
    let ix = env.ix_init_config(&env.admin.pubkey(), env.admin.pubkey(), params.clone());
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "InvalidMint");
    env.usdc = usdc;

    // The deployer initializes and hands governance straight to a multisig vault in the same step.
    let multisig = Keypair::new();
    let ix = env.ix_init_config(&env.admin.pubkey(), multisig.pubkey(), params.clone());
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    let c: Config = env.load(&env.config.clone());
    assert_eq!((c.admin, c.guardian, c.fee_recipient, c.attestor), (multisig.pubkey(), env.guardian.pubkey(), env.fee_recipient.pubkey(), env.attestor.pubkey()));
    assert_eq!((c.usdc_mint, c.paused, c.min_bid_deposit), (env.usdc, false, MIN_BID_DEPOSIT));
    // Once only.
    let ix = env.ix_init_config(&env.admin.pubkey(), env.admin.pubkey(), params);
    assert!(env.exec(&env.admin.insecure_clone(), ix).is_err());
}

#[test]
fn admin_handover_is_two_step() {
    // Fixed: update_config used to replace the admin in one step, so a typo could lock governance forever.
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let next = env.wallet(0);
    let mallory = env.wallet(0);
    let ix = env.ix_propose_admin(&mallory.pubkey(), mallory.pubkey());
    expect_err(env.exec(&mallory, ix), "NotAdmin");
    let ix = env.ix_propose_admin(&admin.pubkey(), next.pubkey());
    env.exec(&admin, ix).unwrap();
    let c: Config = env.load(&env.config.clone());
    assert_eq!((c.admin, c.pending_admin), (admin.pubkey(), next.pubkey()), "nothing changes until accepted");
    let ix = env.ix_accept_admin(&mallory.pubkey());
    expect_err(env.exec(&mallory, ix), "NotPendingAdmin");
    let ix = env.ix_accept_admin(&next.pubkey());
    env.exec(&next, ix).unwrap();
    let c: Config = env.load(&env.config.clone());
    assert_eq!((c.admin, c.pending_admin), (next.pubkey(), Pubkey::default()));
    // The old admin is out.
    let ix = env.ix_update_config(&admin.pubkey(), env.params());
    expect_err(env.exec(&admin, ix), "NotAdmin");
    // A proposal can be withdrawn by proposing the default key.
    let ix = env.ix_propose_admin(&next.pubkey(), mallory.pubkey());
    env.exec(&next, ix).unwrap();
    let ix = env.ix_propose_admin(&next.pubkey(), Pubkey::default());
    env.exec(&next, ix).unwrap();
    let ix = env.ix_accept_admin(&mallory.pubkey());
    expect_err(env.exec(&mallory, ix), "NotPendingAdmin");
}

#[test]
fn config_guard_rails() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let mallory = env.wallet(1);
    let ix = env.ix_update_config(&mallory.pubkey(), env.params());
    expect_err(env.exec(&mallory, ix), "NotAdmin");
    let rejects = |env: &mut Env, f: &dyn Fn(&mut cusp::ConfigParams), err: &str| {
        let mut p = env.params();
        f(&mut p);
        let ix = env.ix_update_config(&admin.pubkey(), p);
        expect_err(env.exec(&admin, ix), err);
    };
    rejects(&mut env, &|p| p.advance_bps = 400, "AdvanceBelowFee");
    rejects(&mut env, &|p| p.penalty_bps = 10_001, "InvalidBps");
    rejects(&mut env, &|p| p.primary_fee_bps = MAX_FEE_BPS + 1, "FeeTooHigh");
    rejects(&mut env, &|p| p.resale_fee_bps = MAX_FEE_BPS + 1, "FeeTooHigh");
    rejects(&mut env, &|p| p.settle_grace_secs = -1, "InvalidDuration");
    rejects(&mut env, &|p| p.channel_dispute_secs = MAX_DURATION_SECS + 1, "InvalidDuration");
}

#[test]
fn live_blocks_keep_their_listing_parameters() {
    // Fixed: fees, advance, penalty and deadlines were read from the live config, so governance could change the
    // terms of a sale after bidders had committed. A block now carries the parameters it was listed under.
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let b = env.list(&p, &m.key, 100 * M, 400_000);
    let mut harsher = env.params();
    harsher.primary_fee_bps = MAX_FEE_BPS;
    harsher.advance_bps = MAX_FEE_BPS;
    harsher.penalty_bps = 10_000;
    harsher.settle_grace_secs = 0;
    let ix = env.ix_update_config(&env.admin.pubkey(), harsher);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    let s = env.commit(&b, &buyer, 400_000, 100 * M, 40 * USDC);
    env.to_reveal(&b);
    env.reveal(&b, &buyer, 400_000, 100 * M, s).unwrap();
    env.to_clear(&b);
    env.clear(&b).unwrap();
    let blk = env.block(&b);
    assert_eq!((blk.primary_fee_bps, blk.advance_bps, blk.penalty_bps, blk.settle_grace_secs), (500, 3_000, 5_000, GRACE));
    assert_eq!((blk.fee_paid, blk.advance_paid), (2 * USDC, 12 * USDC));
    // A block listed now gets the new terms.
    let b2 = env.list(&p, &m.key, 10 * M, 400_000);
    assert_eq!(env.block(&b2).primary_fee_bps, MAX_FEE_BPS);
}

/// A sold block with an open channel (20M settled) and a resale listing of 10M, for the pause tests.
fn market() -> (Env, Prov, Keypair, Keypair, Blk, VoucherKey) {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let other = env.wallet(100);
    let b = sold_block(&mut env, &p, &m, &buyer, 100 * M, 300_000);
    let k = VoucherKey::new();
    let ix = env.ix_open_channel(&b, &buyer.pubkey(), 50 * M, k.pubkey());
    env.exec(&buyer, ix).unwrap();
    let to = env.block(&b).window_start;
    env.warp(to);
    let ch = env.channel_key(&b, &buyer.pubkey());
    env.settle_voucher(&b, &ch, &k, 20 * M).unwrap();
    let ix = env.ix_list_resale(&b, &buyer.pubkey(), 0, 10 * M, 300_000);
    env.exec(&buyer, ix).unwrap();
    (env, p, buyer, other, b, k)
}

#[test]
fn pause_halts_entries_and_keeps_exits_open() {
    let (mut env, p, buyer, other, b, k) = market();
    let ch = env.channel_key(&b, &buyer.pubkey());
    let (admin, guardian, att) = (env.admin.insecure_clone(), env.guardian.insecure_clone(), env.attestor.insecure_clone());

    // Only the guardian or the admin can pause.
    let ix = env.ix_set_paused(&other.pubkey(), true);
    expect_err(env.exec(&other, ix), "NotGuardian");
    let ix = env.ix_set_paused(&guardian.pubkey(), true);
    env.exec(&guardian, ix).unwrap();

    // New positions and settlement stop.
    let w = env.wallet(100);
    let ix = env.ix_register_provider(&w.pubkey(), "n", [1; 32], vec![w.pubkey()], 10 * USDC);
    expect_err(env.exec(&w, ix), "Paused");
    let next = env.blk(&p, &b.model, 1);
    let ix = env.ix_list_block(&next, env.schedule(10 * M, 300_000));
    expect_err(env.exec(&p.kp, ix), "Paused");
    let ix = env.ix_fund_channel(&b, &buyer.pubkey(), M);
    expect_err(env.exec(&buyer, ix), "Paused");
    expect_err(env.settle_voucher(&b, &ch, &k, 30 * M), "Paused");
    let ix = env.ix_report_miss(&att.pubkey(), &b, &ch, M);
    expect_err(env.exec(&att, ix), "Paused");
    let ix = env.ix_buy_resale(&b, &other.pubkey(), &buyer.pubkey(), 0, M, 300_000);
    expect_err(env.exec(&other, ix), "Paused");
    let ix = env.ix_list_resale(&b, &buyer.pubkey(), 1, M, 300_000);
    expect_err(env.exec(&buyer, ix), "Paused");
    let ix = env.ix_attest(&att.pubkey(), &p.key, cusp::AttestationInput {
        latency_ms_sum: 0,
        latency_samples: 0,
        latency_ms_max: 0,
        probes_ok: 1,
        probes_total: 1,
        spot_passed: 0,
        spot_failed: 0,
        evidence: [0; 32],
    });
    expect_err(env.exec(&att, ix), "Paused");

    // Exits stay open: the seller takes back its listing, the buyer asks to close its channel, the provider
    // withdraws.
    let ix = env.ix_cancel_resale(&b, &buyer.pubkey(), 0);
    env.exec(&buyer, ix).unwrap();
    let ix = env.ix_request_close(&b, &buyer.pubkey());
    env.exec(&buyer, ix).unwrap();
    // With a close pending, the provider may still settle what it served (P-5), so a pause cannot be used to
    // run out its dispute window.
    env.settle_voucher(&b, &ch, &k, 30 * M).unwrap();
    // The dispute clock is stopped while the pause holds: an hour later the channel still cannot close.
    let t = env.now() + 3_600;
    env.warp(t);
    let ix = env.ix_close_channel(&b, &buyer.pubkey());
    expect_err(env.exec(&buyer, ix), "ChannelNotClosable");
    let free = env.free_bond(&p);
    let ix = env.ix_withdraw_bond(&p, free);
    env.exec(&p.kp, ix).unwrap();

    // The guardian cannot unpause; the admin can, and the market runs again.
    let ix = env.ix_set_paused(&guardian.pubkey(), false);
    expect_err(env.exec(&guardian, ix), "NotAdmin");
    let ix = env.ix_set_paused(&admin.pubkey(), false);
    env.exec(&admin, ix).unwrap();
    // The dispute period runs from the unpause: one hour of the channel's clock had not passed before it.
    let ix = env.ix_close_channel(&b, &buyer.pubkey());
    expect_err(env.exec(&buyer, ix), "ChannelNotClosable");
    let dispute = env.block(&b).channel_dispute_secs;
    let t = env.now() + dispute;
    env.warp(t);
    let ix = env.ix_close_channel(&b, &buyer.pubkey());
    env.exec(&buyer, ix).unwrap();
    assert_eq!(env.balance(&ata(&buyer.pubkey(), &b.claim_mint)), 70 * M, "unserved 20M + 10M listed + 40M held");
    let ix = env.ix_open_channel(&b, &buyer.pubkey(), 10 * M, k.pubkey());
    env.exec(&buyer, ix).unwrap();
}

#[test]
fn pause_keeps_refunds_claimable() {
    let (mut env, _p, buyer, other, b, _k) = market();
    let ch = env.channel_key(&b, &buyer.pubkey());
    let att = env.attestor.insecure_clone();
    let ix = env.ix_report_miss(&att.pubkey(), &b, &ch, 30 * M);
    env.exec(&att, ix).unwrap();
    env.to_settle(&b);
    let ix = env.ix_settle_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    env.pause(true);
    let ix = env.ix_settle_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "Paused");
    // Anyone can crank the refund; it can only go to the channel owner.
    let before = env.usdc_of(&buyer.pubkey());
    let mut ix = env.ix_claim_refund_by(&b, &other.pubkey(), &buyer.pubkey());
    let owner_usdc_index = ix.accounts.iter().position(|a| a.pubkey == ata(&buyer.pubkey(), &env.usdc)).unwrap();
    ix.accounts[owner_usdc_index].pubkey = ata(&other.pubkey(), &env.usdc);
    expect_err(env.exec(&other, ix), "WrongAccount");
    let ix = env.ix_claim_refund_by(&b, &other.pubkey(), &buyer.pubkey());
    env.exec(&other, ix).unwrap();
    // 30M missed at $0.30 = $9 refund + $4.50 penalty.
    assert_eq!(env.usdc_of(&buyer.pubkey()) - before, 13_500_000);
}

#[test]
fn treasury_pays_the_fee_recipient_only() {
    // Fixed: the admin could send treasury funds to any account, including fees owed to model developers.
    let mut env = Env::new();
    let m = env.model("m", 5_000);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    sold_block(&mut env, &p, &m, &buyer, 100 * M, 400_000);
    assert_eq!(env.balance(&env.treasury.clone()), 2 * USDC, "$2 fee swept, $1 of it owed to the developer");
    let admin = env.admin.insecure_clone();
    let fr = env.fee_recipient.insecure_clone();
    let fr_usdc = env.create_ata(&fr.pubkey(), &env.usdc.clone());
    let mallory = env.wallet(0);
    let ix = env.ix_withdraw_treasury(&mallory.pubkey(), &fr_usdc, USDC);
    expect_err(env.exec(&mallory, ix), "NotAdmin");
    let ix = env.ix_withdraw_treasury(&admin.pubkey(), &ata(&mallory.pubkey(), &env.usdc), USDC);
    expect_err(env.exec(&admin, ix), "WrongAccount");
    let ix = env.ix_withdraw_treasury(&admin.pubkey(), &fr_usdc, USDC + 1);
    expect_err(env.exec(&admin, ix), "TreasuryReserved");
    let ix = env.ix_withdraw_treasury(&admin.pubkey(), &fr_usdc, USDC);
    env.exec(&admin, ix).unwrap();
    assert_eq!(env.balance(&fr_usdc), USDC);
    // The developer's dollar is still there to claim.
    let ix = env.ix_claim_dev_fees(&m.key, &m.dev_usdc);
    env.exec(&admin, ix).unwrap();
    assert_eq!((env.balance(&m.dev_usdc), env.balance(&env.treasury.clone())), (USDC, 0));
}

#[test]
fn block_accounts_close_once_nothing_depends_on_them() {
    // Fixed: block, bid book and escrow accounts were never closed, so their rent was lost and dust stayed stranded.
    let (mut env, p, buyer, other, b, _k) = market();
    let ch = env.channel_key(&b, &buyer.pubkey());
    let att = env.attestor.insecure_clone();
    let ix = env.ix_close_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "BlockNotClosable");
    let ix = env.ix_report_miss(&att.pubkey(), &b, &ch, 10 * M);
    env.exec(&att, ix).unwrap();
    env.to_settle(&b);
    let ix = env.ix_settle_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();

    // Still open: the channel (with a refund to claim) and the listing.
    let ix = env.ix_close_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "BlockNotClosable");
    // After settlement anyone may close leftovers; rent goes back to their owners.
    let ix = env.ix_close_channel_by(&b, &other.pubkey(), &buyer.pubkey(), false);
    expect_err(env.exec(&other, ix), "RefundPending");
    let ix = env.ix_claim_refund_by(&b, &other.pubkey(), &buyer.pubkey());
    env.exec(&other, ix).unwrap();
    let lamports = env.svm.get_balance(&buyer.pubkey()).unwrap();
    let ix = env.ix_close_channel_by(&b, &other.pubkey(), &buyer.pubkey(), false);
    env.exec(&other, ix).unwrap();
    assert!(env.svm.get_balance(&buyer.pubkey()).unwrap() > lamports, "channel rent returned to its owner");
    let ix = env.ix_close_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "BlockNotClosable");
    let ix = env.ix_cancel_resale_by(&b, &other.pubkey(), &buyer.pubkey(), 0, false);
    env.exec(&other, ix).unwrap();

    // Delivery since the last sweep has not reached the model's totals yet.
    let ix = env.ix_close_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "FeesNotSwept");
    env.sweep(&b);
    let treasury_before = env.balance(&env.treasury.clone());
    let dust = env.balance(&b.escrow);
    let rent = env.svm.get_balance(&p.kp.pubkey()).unwrap();
    let ix = env.ix_close_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    assert!(!env.exists(&b.key) && !env.exists(&b.book) && !env.exists(&b.escrow));
    assert!(env.svm.get_balance(&p.kp.pubkey()).unwrap() > rent);
    assert_eq!(env.balance(&env.treasury.clone()) - treasury_before, dust);
}

#[test]
fn cancelled_block_closes_after_every_bid_is_refunded() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let w = env.wallet(100);
    let b = env.list(&p, &m.key, 10 * M, 300_000);
    env.commit(&b, &w, 300_000, 10 * M, 3 * USDC);
    env.to_clear(&b);
    env.clear(&b).unwrap();
    assert_eq!(env.block(&b).state, BlockState::Cancelled);
    let ix = env.ix_close_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "BlockNotClosable");
    env.settle_bid(&b, &w.pubkey()).unwrap();
    // The listing has not been counted into the model and config totals yet: a sweep comes first.
    let ix = env.ix_close_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "FeesNotSwept");
    env.sweep(&b);
    let ix = env.ix_close_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    assert!(!env.exists(&b.key));
    assert_eq!(env.usdc_of(&w.pubkey()), 100 * USDC);
}
