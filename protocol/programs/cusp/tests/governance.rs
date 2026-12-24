mod common;

use {
    common::*,
    cusp::{events::Role, state::*},
    solana_keypair::Keypair,
    solana_signer::Signer,
};

#[test]
fn init_config_only_by_upgrade_authority_and_sets_devnet_params() {
    let mut env = Env::deployed();
    let stranger = env.wallet(0);
    let ix = env.ix_init_config(&stranger.pubkey(), stranger.pubkey(), devnet_params());
    expect_err(env.exec(&stranger, ix), "NotUpgradeAuthority");

    // A ProgramData account other than this program's is refused.
    let mut ix = env.ix_init_config(&env.admin.pubkey(), env.admin.pubkey(), devnet_params());
    let fake = env.create_mint(6);
    ix.accounts[1].pubkey = fake;
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "WrongAccount");

    let mut bad = devnet_params();
    bad.fee_bps = 2_001;
    let ix = env.ix_init_config(&env.admin.pubkey(), env.admin.pubkey(), bad);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "FeeTooHigh");

    let ix = env.ix_init_config(&env.admin.pubkey(), env.admin.pubkey(), devnet_params());
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    let c = env.config_account();
    assert_eq!((c.fee_bps, c.dev_share_bps, c.max_royalty_bps), (200, 100, 1_000));
    assert_eq!((c.min_stake, c.unbonding_secs, c.claim_window_secs, c.unclaimed_sweep_secs), (MIN_STAKE, 7 * DAY, 7 * DAY, 30 * DAY));
    assert_eq!(c.operator, env.operator.pubkey());
    assert!(c.is_attestor(&env.attestor.pubkey()));
    assert!(!c.is_attestor(&Pubkey::default()), "an empty attestor slot is nobody");
    let pool: OpenWeightsPool = env.load(&env.pool);
    assert_eq!(pool.vault, env.pool_vault);

    // Once only.
    let ix = env.ix_init_config(&env.admin.pubkey(), env.admin.pubkey(), devnet_params());
    assert!(env.exec(&env.admin.insecure_clone(), ix).is_err());
}

use anchor_lang::prelude::Pubkey;

#[test]
fn roles_and_two_step_admin_handover() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let stranger = env.wallet(0);

    let ix = env.ix_set_role(&stranger.pubkey(), Role::Operator, 0, stranger.pubkey());
    expect_err(env.exec(&stranger, ix), "NotAdmin");

    let second = Keypair::new();
    let ix = env.ix_set_role(&admin.pubkey(), Role::Attestor, 2, second.pubkey());
    env.exec(&admin, ix).unwrap();
    assert!(env.config_account().is_attestor(&second.pubkey()));
    let ix = env.ix_set_role(&admin.pubkey(), Role::Attestor, 3, second.pubkey());
    expect_err(env.exec(&admin, ix), "InvalidRoleSlot");
    let ix = env.ix_set_role(&admin.pubkey(), Role::Pauser, 1, second.pubkey());
    expect_err(env.exec(&admin, ix), "InvalidRoleSlot");

    let next = env.wallet(0);
    let ix = env.ix_propose_admin(&admin.pubkey(), next.pubkey());
    env.exec(&admin, ix).unwrap();
    let ix = env.ix_accept_admin(&stranger.pubkey());
    expect_err(env.exec(&stranger, ix), "NotPendingAdmin");
    let ix = env.ix_accept_admin(&next.pubkey());
    env.exec(&next, ix).unwrap();
    let c = env.config_account();
    assert_eq!(c.admin, next.pubkey());
    assert_eq!(c.pending_admin, Pubkey::default());
    let ix = env.ix_update_config(&admin.pubkey(), devnet_params());
    expect_err(env.exec(&admin, ix), "NotAdmin");
}

#[test]
fn pause_semantics() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let pauser = env.pauser.insecure_clone();
    let root = [1u8; 32];
    env.model(root, "qwen/qwen3-8b");
    let p = env.provider_with_stake(20);
    let ix = env.ix_upsert_offer(&p.authority(), root, terms(100_000, 400_000));
    env.exec(&p.kp, ix).unwrap();

    let stranger = env.wallet(0);
    let ix = env.ix_set_paused(&stranger.pubkey(), true);
    expect_err(env.exec(&stranger, ix), "NotPauser");
    let ix = env.ix_set_paused(&pauser.pubkey(), true);
    env.exec(&pauser, ix).unwrap();
    assert!(env.config_account().paused);

    // Nothing new comes in while paused.
    let newcomer = env.wallet(100);
    let ix = env.ix_register_provider(&newcomer.pubkey(), "late", "", 10 * USDC);
    expect_err(env.exec(&newcomer, ix), "Paused");
    let payer = env.wallet(0);
    let ix = env.ix_register_model(&payer.pubkey(), model_args([2; 32], "qwen/qwen3-4b"));
    expect_err(env.exec(&payer, ix), "Paused");
    let ix = env.ix_upsert_offer(&p.authority(), root, terms(90_000, 300_000));
    expect_err(env.exec(&p.kp, ix), "Paused");
    let ix = env.ix_add_stake(&p.authority(), USDC);
    expect_err(env.exec(&p.kp, ix), "Paused");
    let k = Keypair::new();
    let ix = env.ix_add_receipt_key(&p.authority(), &k.pubkey());
    expect_err(env.exec_with(&p.kp, &[&p.kp, &k], &[ix]), "Paused");

    // Exits keep working.
    let ix = env.ix_close_offer(&p.authority(), root);
    env.exec(&p.kp, ix).unwrap();
    let ix = env.ix_remove_receipt_key(&p.authority(), &p.rkey.pubkey());
    env.exec(&p.kp, ix).unwrap();
    let ix = env.ix_request_unstake(&p.authority(), 20 * USDC);
    env.exec(&p.kp, ix).unwrap();
    env.advance(UNBONDING);
    let before = env.usdc_of(&p.authority());
    let ix = env.ix_withdraw_stake(&p.authority());
    env.exec(&p.kp, ix).unwrap();
    assert_eq!(env.usdc_of(&p.authority()) - before, 20 * USDC);
    // Attestors can still suspend during an incident.
    let ix = env.ix_set_provider_status(&env.attestor.pubkey(), &p.authority(), ProviderStatus::Suspended);
    env.exec(&env.attestor.insecure_clone(), ix).unwrap();

    // Only the admin unpauses.
    let ix = env.ix_set_paused(&pauser.pubkey(), false);
    expect_err(env.exec(&pauser, ix), "NotAdmin");
    let ix = env.ix_set_paused(&admin.pubkey(), false);
    env.exec(&admin, ix).unwrap();
    let ix = env.ix_register_provider(&newcomer.pubkey(), "late", "", 10 * USDC);
    env.exec(&newcomer, ix).unwrap();
}

#[test]
fn the_settlement_mint_switches_only_while_nothing_uses_it() {
    let mut env = Env::new();
    let test_usdc = env.create_mint(6);
    let stranger = env.wallet(0);
    let ix = env.ix_set_usdc_mint(&stranger.pubkey(), test_usdc);
    expect_err(env.exec(&stranger, ix), "NotAdmin");
    let seven = env.create_mint(7);
    let admin = env.admin.insecure_clone();
    let ix = env.ix_set_usdc_mint(&admin.pubkey(), seven);
    expect_err(env.exec(&admin, ix), "InvalidMint");

    let ix = env.ix_set_usdc_mint(&admin.pubkey(), test_usdc);
    env.exec(&admin, ix).unwrap();
    let vault = pda(&[b"pool_usdc", test_usdc.as_ref()]);
    assert_eq!(env.config_account().usdc_mint, test_usdc);
    assert_eq!(env.load::<OpenWeightsPool>(&env.pool).vault, vault);

    // Stake now moves in the new mint; after that the mint is locked.
    env.usdc = test_usdc;
    env.pool_vault = vault;
    let p = env.provider_with_stake(10);
    assert_eq!(env.load::<Provider>(&pda(&[b"provider", p.kp.pubkey().as_ref()])).stake, 10 * USDC);
    let other = env.create_mint(6);
    let ix = env.ix_set_usdc_mint(&admin.pubkey(), other);
    expect_err(env.exec(&admin, ix), "MintInUse");
}

