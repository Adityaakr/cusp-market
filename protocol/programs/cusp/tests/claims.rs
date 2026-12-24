mod common;

use {
    common::*,
    cusp::{events::*, state::*, FundEntry},
    solana_signer::Signer,
};

const ROOT: [u8; 32] = [0x11; 32];

/// A registered model whose vault holds `amount` micro-USDC from yesterday's usage.
fn funded_model(env: &mut Env, amount: u64) -> u64 {
    env.model(ROOT, "nous/hermes-4-14b");
    let source = env.operator_vault(1_000);
    let epoch = env.today() - 1;
    env.anchor_usage(epoch, &[(ROOT, amount)]);
    let op = env.operator.insecure_clone();
    let ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, epoch, amount, vec![FundEntry { manifest_root: ROOT, amount }]);
    env.exec(&op, ix).unwrap();
    epoch
}

#[test]
fn claim_finalize_withdraw() {
    let mut env = Env::new();
    funded_model(&mut env, 5 * USDC);
    assert_eq!(env.balance(&dev_vault_usdc(&ROOT)), 5 * USDC);
    let cv = env.claim_verifier.insecure_clone();
    let dev = env.wallet(0);
    let stranger = env.wallet(0);

    // Only the claim verifier attests, within the royalty cap.
    let ix = env.ix_attest_claim(&stranger.pubkey(), ROOT, dev.pubkey(), 0);
    expect_err(env.exec(&stranger, ix), "NotClaimVerifier");
    let ix = env.ix_attest_claim(&cv.pubkey(), ROOT, dev.pubkey(), 1_001);
    expect_err(env.exec(&cv, ix), "RoyaltyTooHigh");
    let ix = env.ix_attest_claim(&cv.pubkey(), ROOT, dev.pubkey(), 500);
    let meta = env.run_as(&cv, ix).unwrap();
    let ev = events::<ModelClaimChanged>(&meta);
    assert_eq!((ev[0].state, ev[0].payout, ev[0].royalty_bps), (ClaimState::Pending, dev.pubkey(), 500));
    let m: ModelEntry = env.load(&model_pda(&ROOT));
    assert_eq!((m.claim.challenge_until, m.claim.evidence_hash), (env.now() + CLAIM_WINDOW, [6; 32]));
    let ix = env.ix_attest_claim(&cv.pubkey(), ROOT, stranger.pubkey(), 0);
    expect_err(env.exec(&cv, ix), "WrongClaimState");

    // Not before the window ends, and no withdrawals while pending.
    let ix = env.ix_finalize_claim(&stranger.pubkey(), ROOT);
    expect_err(env.exec(&stranger, ix), "ChallengeWindowOpen");
    let dest = ata(&dev.pubkey(), &env.usdc);
    let ix = env.ix_withdraw_royalty(&dev.pubkey(), ROOT, dest, USDC);
    expect_err(env.exec(&dev, ix), "WrongClaimState");

    env.advance(CLAIM_WINDOW);
    let ix = env.ix_challenge_claim(&stranger.pubkey(), ROOT);
    expect_err(env.exec(&stranger, ix), "ChallengeWindowClosed");
    let ix = env.ix_finalize_claim(&stranger.pubkey(), ROOT);
    env.exec(&stranger, ix).unwrap();
    assert_eq!(env.load::<ModelEntry>(&model_pda(&ROOT)).claim.state, ClaimState::Claimed);

    // Only the payout withdraws, up to the balance.
    let ix = env.ix_withdraw_royalty(&stranger.pubkey(), ROOT, ata(&stranger.pubkey(), &env.usdc), USDC);
    expect_err(env.exec(&stranger, ix), "NotPayout");
    let ix = env.ix_withdraw_royalty(&dev.pubkey(), ROOT, dest, 5 * USDC + 1);
    expect_err(env.exec(&dev, ix), "InsufficientVault");
    let ix = env.ix_withdraw_royalty(&dev.pubkey(), ROOT, dest, 2 * USDC);
    env.exec(&dev, ix).unwrap();
    let ix = env.ix_withdraw_royalty(&dev.pubkey(), ROOT, dest, 3 * USDC);
    env.exec(&dev, ix).unwrap();
    assert_eq!(env.usdc_of(&dev.pubkey()), 5 * USDC);
    let v: DevVault = env.load(&dev_vault_pda(&ROOT));
    assert_eq!((v.accrued, v.withdrawn, v.balance()), (5 * USDC, 5 * USDC, 0));

    // The payout sets its royalty within the cap; a claimed model is never swept.
    let ix = env.ix_set_royalty(&dev.pubkey(), ROOT, 1_000);
    env.exec(&dev, ix).unwrap();
    assert_eq!(env.load::<ModelEntry>(&model_pda(&ROOT)).claim.royalty_bps, 1_000);
    let ix = env.ix_set_royalty(&dev.pubkey(), ROOT, 1_001);
    expect_err(env.exec(&dev, ix), "RoyaltyTooHigh");
    env.advance(SWEEP * 2);
    let ix = env.ix_sweep(&stranger.pubkey(), ROOT);
    expect_err(env.exec(&stranger, ix), "WrongClaimState");
}

#[test]
fn challenge_and_admin_resolution_both_ways() {
    let mut env = Env::new();
    funded_model(&mut env, USDC);
    let cv = env.claim_verifier.insecure_clone();
    let admin = env.admin.insecure_clone();
    let impostor = env.wallet(0);
    let real = env.wallet(0);
    let watcher = env.wallet(0);

    // A wrong claim is challenged and rejected: back to unclaimed.
    let ix = env.ix_attest_claim(&cv.pubkey(), ROOT, impostor.pubkey(), 0);
    env.exec(&cv, ix).unwrap();
    let ix = env.ix_challenge_claim(&watcher.pubkey(), ROOT);
    env.exec(&watcher, ix).unwrap();
    let m: ModelEntry = env.load(&model_pda(&ROOT));
    assert_eq!((m.claim.state, m.claim.challenger, m.claim.challenge_hash), (ClaimState::Challenged, watcher.pubkey(), [7; 32]));
    env.advance(CLAIM_WINDOW);
    let ix = env.ix_finalize_claim(&impostor.pubkey(), ROOT);
    expect_err(env.exec(&impostor, ix), "WrongClaimState");
    let ix = env.ix_resolve_claim(&watcher.pubkey(), ROOT, true);
    expect_err(env.exec(&watcher, ix), "NotAdmin");
    let ix = env.ix_resolve_claim(&admin.pubkey(), ROOT, false);
    env.exec(&admin, ix).unwrap();
    assert_eq!(env.load::<ModelEntry>(&model_pda(&ROOT)).claim, ModelClaim::default());

    // The real developer's claim is challenged too, and upheld.
    let ix = env.ix_attest_claim(&cv.pubkey(), ROOT, real.pubkey(), 0);
    env.exec(&cv, ix).unwrap();
    let ix = env.ix_challenge_claim(&impostor.pubkey(), ROOT);
    env.exec(&impostor, ix).unwrap();
    let ix = env.ix_resolve_claim(&admin.pubkey(), ROOT, true);
    env.exec(&admin, ix).unwrap();
    let m: ModelEntry = env.load(&model_pda(&ROOT));
    assert_eq!((m.claim.state, m.claim.payout), (ClaimState::Claimed, real.pubkey()));
    let ix = env.ix_withdraw_royalty(&real.pubkey(), ROOT, ata(&real.pubkey(), &env.usdc), USDC);
    env.exec(&real, ix).unwrap();
    assert_eq!(env.usdc_of(&real.pubkey()), USDC);
}

#[test]
fn sweep_only_after_the_window_then_pool_pays_claimed_developers() {
    let mut env = Env::new();
    let t_first = env.now();
    let first_epoch = funded_model(&mut env, 3 * USDC);
    let anyone = env.wallet(0);

    let ix = env.ix_sweep(&anyone.pubkey(), ROOT);
    expect_err(env.exec(&anyone, ix), "NothingToSweep");

    // A second accrual ten days later.
    env.advance(10 * DAY);
    let source = ata(&env.operator.pubkey(), &env.usdc);
    let e2 = env.today() - 1;
    env.anchor_usage(e2, &[(ROOT, 2 * USDC)]);
    let op = env.operator.insecure_clone();
    let ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, e2, 2 * USDC, vec![FundEntry { manifest_root: ROOT, amount: 2 * USDC }]);
    env.exec(&op, ix).unwrap();
    assert!(e2 > first_epoch);

    // Just before the first accrual is a full window old: nothing.
    env.warp(t_first + SWEEP - 1);
    let ix = env.ix_sweep(&anyone.pubkey(), ROOT);
    expect_err(env.exec(&anyone, ix), "NothingToSweep");

    // Once the first accrual is old enough, only it goes; the second stays.
    env.warp(t_first + SWEEP + SWEEP / 12);
    let ix = env.ix_sweep(&anyone.pubkey(), ROOT);
    let meta = env.run_as(&anyone, ix).unwrap();
    assert_eq!(events::<UnclaimedSwept>(&meta)[0].amount, 3 * USDC);
    assert_eq!(env.balance(&env.pool_vault), 3 * USDC);
    assert_eq!(env.balance(&dev_vault_usdc(&ROOT)), 2 * USDC);
    let ix = env.ix_sweep(&anyone.pubkey(), ROOT);
    expect_err(env.exec(&anyone, ix), "NothingToSweep");
    let pool: OpenWeightsPool = env.load(&env.pool);
    assert_eq!(pool.received, 3 * USDC);

    // A pending claim stops the sweep.
    let cv = env.claim_verifier.insecure_clone();
    let dev = env.wallet(0);
    let ix = env.ix_attest_claim(&cv.pubkey(), ROOT, dev.pubkey(), 0);
    env.exec(&cv, ix).unwrap();
    env.advance(SWEEP);
    let ix = env.ix_sweep(&anyone.pubkey(), ROOT);
    expect_err(env.exec(&anyone, ix), "WrongClaimState");

    // The pool pays claimed models only.
    let other = [0x22; 32];
    env.model(other, "prime/intellect-4");
    let pe = env.today() - 1;
    env.anchor_usage(pe, &[(ROOT, 7), (other, 9)]);
    let ix = env.ix_distribute_pool(&op.pubkey(), pe, USDC, vec![FundEntry { manifest_root: ROOT, amount: USDC }]);
    expect_err(env.exec(&op, ix), "NotClaimed");
    let ix = env.ix_finalize_claim(&anyone.pubkey(), ROOT);
    env.exec(&anyone, ix).unwrap();
    let ix = env.ix_distribute_pool(&anyone.pubkey(), pe, USDC, vec![FundEntry { manifest_root: ROOT, amount: USDC }]);
    expect_err(env.exec(&anyone, ix), "NotOperator");
    let ix = env.ix_distribute_pool(&op.pubkey(), pe, USDC, vec![FundEntry { manifest_root: ROOT, amount: USDC }]);
    env.exec(&op, ix).unwrap();
    assert_eq!(env.balance(&env.pool_vault), 2 * USDC);
    let ix = env.ix_distribute_pool(&op.pubkey(), pe, USDC, vec![FundEntry { manifest_root: ROOT, amount: USDC }]);
    expect_err(env.exec(&op, ix), "AlreadyFunded");
    let ix = env.ix_withdraw_royalty(&dev.pubkey(), ROOT, ata(&dev.pubkey(), &env.usdc), 3 * USDC);
    env.exec(&dev, ix).unwrap();
    assert_eq!(env.usdc_of(&dev.pubkey()), 3 * USDC);
    let pool: OpenWeightsPool = env.load(&env.pool);
    assert_eq!((pool.received, pool.paid), (3 * USDC, USDC));
}
