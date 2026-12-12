//! Program v1.1 halts and roles: pauses that lapse after 72 hours unless the admin renews them, block clocks that stop
//! while halted (up to a cap) so no deadline runs out during a halt (P-5); per-role setters and the emergency role,
//! which can freeze everything, exits included, and remove the guardian or the attestor (P-18).

mod common;

use {
    anchor_lang::prelude::Pubkey,
    common::*,
    cusp::{
        events::{FreezeSet, PauseSet, Role, RoleSet},
        state::*,
    },
    solana_keypair::Keypair,
    solana_signer::Signer,
};

fn paused_by(env: &mut Env, who: &Keypair, paused: bool) -> Result<(), String> {
    let ix = env.ix_set_paused(&who.pubkey(), paused);
    env.exec(who, ix)
}

#[test]
fn guardian_pause_lapses_and_cannot_be_extended() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let guardian = env.guardian.insecure_clone();
    let admin = env.admin.insecure_clone();
    let t0 = env.now();
    let ix = env.ix_set_paused(&guardian.pubkey(), true);
    let meta = env.run_as(&guardian, ix).unwrap();
    assert_eq!(events::<PauseSet>(&meta)[0].expires_at, t0 + PAUSE_SECS);
    // The guardian cannot stack pauses to keep the market shut.
    let t = t0 + PAUSE_SECS - 60;
    env.warp(t);
    expect_err(paused_by(&mut env, &guardian, true), "PauseActive");
    let next = env.blk(&p, &m.key, 0);
    let ix = env.ix_list_block(&next, env.schedule(10 * M, 300_000));
    expect_err(env.exec(&p.kp, ix), "Paused");
    // At 72 hours it lapses on its own: no transaction needed.
    env.warp(t0 + PAUSE_SECS);
    let ix = env.ix_list_block(&next, env.schedule(10 * M, 300_000));
    env.exec(&p.kp, ix).unwrap();
    // The admin can renew a pause while it is in force; the guardian can pause again once it lapsed.
    paused_by(&mut env, &guardian, true).unwrap();
    let t = env.now() + 3_600;
    env.warp(t);
    paused_by(&mut env, &admin, true).unwrap();
    assert_eq!(env.config_account().pause_expires_at, t + PAUSE_SECS);
    // The emergency key can lift a pause too.
    let emergency = env.emergency.insecure_clone();
    paused_by(&mut env, &emergency, false).unwrap();
    assert!(!env.config_account().is_paused(env.now()));
}

#[test]
fn halts_stop_block_clocks_up_to_the_cap() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let b = sold_block(&mut env, &p, &m, &buyer, 100 * M, 300_000);
    env.to_window(&b);
    let end = env.block(&b).window_end;
    let admin = env.admin.insecure_clone();

    // A one-day pause moves every deadline of the block back by one day.
    let t = env.now() + DAY;
    env.warp(t);
    paused_by(&mut env, &admin, true).unwrap();
    env.warp(t + DAY);
    paused_by(&mut env, &admin, false).unwrap();
    assert_eq!(env.block(&b).clock_stop(&env.config_account(), env.now()), DAY);
    env.warp(end + GRACE + 1);
    let ix = env.ix_settle_block(&b);
    expect_err(env.exec(&admin, ix), "WindowNotOver");
    // By wall time the window closed an hour ago; by the block's clock it is still open, so the buyer can still
    // redeem and the provider can still settle.
    let (ch, k) = env.open(&b, &buyer, 10 * M);
    env.settle_voucher(&b, &ch, &k, 5 * M).unwrap();

    // The admin renews pauses back to back for 9 days: the block's clock stops for 7 at most.
    let t = env.now();
    paused_by(&mut env, &admin, true).unwrap();
    for i in 1..=3 {
        env.warp(t + i * (PAUSE_SECS - 3_600));
        paused_by(&mut env, &admin, true).unwrap();
    }
    env.warp(t + 9 * DAY);
    paused_by(&mut env, &admin, false).unwrap();
    let cfg = env.config_account();
    assert_eq!(cfg.halted_secs(env.now()), DAY + 9 * DAY);
    assert_eq!(env.block(&b).clock_stop(&cfg, env.now()), MAX_CLOCK_STOP);
    // Deadline: window end + grace + 7 days of stopped clock.
    env.warp(end + GRACE + MAX_CLOCK_STOP);
    let ix = env.ix_settle_block(&b);
    expect_err(env.exec(&admin, ix), "WindowNotOver");
    env.warp(end + GRACE + MAX_CLOCK_STOP + 1);
    let ix = env.ix_settle_block(&b);
    env.exec(&admin, ix).unwrap();
}

#[test]
fn a_lapsed_pause_stops_the_clock_only_while_it_held() {
    let mut env = Env::new();
    let guardian = env.guardian.insecure_clone();
    paused_by(&mut env, &guardian, true).unwrap();
    let t = env.now();
    // Nobody touches anything for ten days: only the 72 hours of the pause count.
    env.warp(t + 10 * DAY);
    assert_eq!(env.config_account().halted_secs(env.now()), PAUSE_SECS);
    // A block listed now starts from a fresh base: earlier halts do not stop its clock.
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let b = env.list(&p, &m.key, 10 * M, 300_000);
    assert_eq!(env.block(&b).clock_stop(&env.config_account(), env.now()), 0);
}

#[test]
fn roles_are_set_one_at_a_time_by_the_admin() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let old_guardian = env.guardian.insecure_clone();
    let new_guardian = env.wallet(0);
    let mallory = env.wallet(0);
    let ix = env.ix_set_role(&mallory.pubkey(), Role::Guardian, mallory.pubkey());
    expect_err(env.exec(&mallory, ix), "NotAdmin");
    let ix = env.ix_set_role(&admin.pubkey(), Role::Guardian, new_guardian.pubkey());
    let meta = env.run_as(&admin, ix).unwrap();
    let e = &events::<RoleSet>(&meta)[0];
    assert_eq!((e.role, e.key, e.by), (Role::Guardian, new_guardian.pubkey(), admin.pubkey()));
    expect_err(paused_by(&mut env, &old_guardian, true), "NotGuardian");
    paused_by(&mut env, &new_guardian, true).unwrap();
    paused_by(&mut env, &admin, false).unwrap();
    // Every role has its own setter; changing the economic parameters never touches them.
    let fr = env.wallet(0);
    let att = env.wallet(0);
    let em = env.wallet(0);
    for (role, key) in [(Role::FeeRecipient, fr.pubkey()), (Role::Attestor, att.pubkey()), (Role::Emergency, em.pubkey())] {
        let ix = env.ix_set_role(&admin.pubkey(), role, key);
        env.exec(&admin, ix).unwrap();
    }
    let mut params = env.params();
    params.penalty_bps = 6_000;
    let ix = env.ix_update_config(&admin.pubkey(), params);
    env.exec(&admin, ix).unwrap();
    let c = env.config_account();
    assert_eq!((c.guardian, c.attestor, c.fee_recipient, c.emergency, c.penalty_bps), (new_guardian.pubkey(), att.pubkey(), fr.pubkey(), em.pubkey(), 6_000));
}

#[test]
fn emergency_freeze_halts_exits_and_cannot_be_renewed() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let b = sold_block(&mut env, &p, &m, &buyer, 100 * M, 300_000);
    let (ch, k) = env.open(&b, &buyer, 50 * M);
    env.to_window(&b);
    env.settle_voucher(&b, &ch, &k, 10 * M).unwrap();
    let ix = env.ix_list_resale(&b, &buyer.pubkey(), 0, 10 * M, 300_000);
    env.exec(&buyer, ix).unwrap();
    let ix = env.ix_request_close(&b, &buyer.pubkey());
    env.exec(&buyer, ix).unwrap();
    let (admin, guardian, emergency) = (env.admin.insecure_clone(), env.guardian.insecure_clone(), env.emergency.insecure_clone());

    // Only the emergency key freezes; not the admin, not the guardian.
    for who in [&admin, &guardian] {
        let ix = env.ix_freeze(&who.pubkey());
        expect_err(env.exec(who, ix), "NotEmergency");
    }
    let t0 = env.now();
    let ix = env.ix_freeze(&emergency.pubkey());
    let meta = env.run_as(&emergency, ix).unwrap();
    assert_eq!(events::<FreezeSet>(&meta)[0].frozen_until, t0 + FREEZE_SECS);
    let ix = env.ix_freeze(&emergency.pubkey());
    expect_err(env.exec(&emergency, ix), "FreezeActive");

    // Exits stop too: nothing moves while a key compromise is being handled.
    let ix = env.ix_cancel_resale(&b, &buyer.pubkey(), 0);
    expect_err(env.exec(&buyer, ix), "Frozen");
    let ix = env.ix_withdraw_bond(&p, USDC);
    expect_err(env.exec(&p.kp, ix), "Frozen");
    expect_err(env.settle_voucher(&b, &ch, &k, 20 * M), "Frozen");
    let ix = env.ix_sweep_fees(&b);
    expect_err(env.exec(&admin, ix), "Frozen");
    let fr_usdc = env.create_ata(&env.fee_recipient.pubkey(), &env.usdc.clone());
    let ix = env.ix_withdraw_treasury(&admin.pubkey(), &fr_usdc, 1);
    expect_err(env.exec(&admin, ix), "Frozen");
    let w = env.wallet(100);
    let ix = env.ix_register_provider(&w.pubkey(), "n", [1; 32], vec![w.pubkey()], 10 * USDC);
    expect_err(env.exec(&w, ix), "Frozen");
    // The owner can still narrow what settles.
    let ix = env.ix_revoke_signer(&buyer.pubkey(), &ch);
    env.exec(&buyer, ix).unwrap();
    let ix = env.ix_set_signer(&buyer.pubkey(), &ch, k.pubkey(), open_policy());
    env.exec(&buyer, ix).unwrap();
    // The dispute clock is stopped: the freeze cannot run out the provider's window to settle.
    env.warp(t0 + FREEZE_SECS);
    let ix = env.ix_close_channel(&b, &buyer.pubkey());
    expect_err(env.exec(&buyer, ix), "ChannelNotClosable");
    // It lapses after 72 hours; the provider settles inside its dispute window, then the channel closes.
    env.settle_voucher(&b, &ch, &k, 20 * M).unwrap();
    let ix = env.ix_cancel_resale(&b, &buyer.pubkey(), 0);
    env.exec(&buyer, ix).unwrap();

    // A second freeze, lifted early by the admin (or the emergency key); the guardian cannot lift it.
    let ix = env.ix_freeze(&emergency.pubkey());
    env.exec(&emergency, ix).unwrap();
    let ix = env.ix_unfreeze(&guardian.pubkey());
    expect_err(env.exec(&guardian, ix), "NotEmergency");
    let ix = env.ix_unfreeze(&admin.pubkey());
    env.exec(&admin, ix).unwrap();
    let ix = env.ix_withdraw_bond(&p, USDC);
    env.exec(&p.kp, ix).unwrap();
    let t = env.now() + 3_601;
    env.warp(t);
    let ix = env.ix_close_channel(&b, &buyer.pubkey());
    env.exec(&buyer, ix).unwrap();
}

#[test]
fn emergency_removes_guardian_or_attestor_only() {
    let mut env = Env::new();
    let (admin, guardian, attestor, emergency) =
        (env.admin.insecure_clone(), env.guardian.insecure_clone(), env.attestor.insecure_clone(), env.emergency.insecure_clone());
    let p = env.provider_with_bond(10);
    let ix = env.ix_remove_role(&admin.pubkey(), Role::Guardian);
    expect_err(env.exec(&admin, ix), "NotEmergency");
    for role in [Role::FeeRecipient, Role::Emergency] {
        let ix = env.ix_remove_role(&emergency.pubkey(), role);
        expect_err(env.exec(&emergency, ix), "NotAdmin");
    }
    let ix = env.ix_remove_role(&emergency.pubkey(), Role::Guardian);
    let meta = env.run_as(&emergency, ix).unwrap();
    assert_eq!(events::<RoleSet>(&meta)[0].key, Pubkey::default());
    expect_err(paused_by(&mut env, &guardian, true), "NotGuardian");
    let ix = env.ix_remove_role(&emergency.pubkey(), Role::Attestor);
    env.exec(&emergency, ix).unwrap();
    let input = cusp::AttestationInput { latency_ms_sum: 0, latency_samples: 0, latency_ms_max: 0, probes_ok: 1, probes_total: 1, spot_passed: 0, spot_failed: 0, evidence: [0; 32] };
    let ix = env.ix_attest(&attestor.pubkey(), &p.key, input);
    expect_err(env.exec(&attestor, ix), "WrongAccount");
    // The admin appoints replacements.
    let ix = env.ix_set_role(&admin.pubkey(), Role::Guardian, guardian.pubkey());
    env.exec(&admin, ix).unwrap();
    paused_by(&mut env, &guardian, true).unwrap();
}

