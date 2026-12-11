//! init_config, update_config, withdraw_treasury, register_model, update_model, register_provider, top_up_bond,
//! withdraw_bond, update_provider, attest_provider.

mod common;

use {
    common::*,
    cusp::{math::model_hash, state::*, AttestationInput},
    solana_signer::Signer,
};

#[test]
fn config_admin_only_and_validated() {
    let mut env = Env::new();
    let c: Config = env.load(&env.config.clone());
    assert_eq!((c.primary_fee_bps, c.resale_fee_bps, c.advance_bps, c.bond_bps, c.penalty_bps), (500, 100, 3_000, 2_000, 5_000));
    // Init runs once.
    let ix = env.ix_init_config(default_params(env.attestor.pubkey()));
    assert!(env.exec(&env.admin.insecure_clone(), ix).is_err());
    let mallory = env.wallet(1);
    let ix = env.ix_update_config(&mallory.pubkey(), default_params(mallory.pubkey()), None);
    expect_err(env.exec(&mallory, ix), "WrongAccount");
    let mut bad = default_params(env.attestor.pubkey());
    bad.advance_bps = 400; // below the 5% fee that is paid out of it
    let ix = env.ix_update_config(&env.admin.pubkey(), bad, None);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "AdvanceBelowFee");
    let mut bad = default_params(env.attestor.pubkey());
    bad.penalty_bps = 10_001;
    let ix = env.ix_update_config(&env.admin.pubkey(), bad, None);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "InvalidBps");
    let mut ok = default_params(env.attestor.pubkey());
    ok.resale_fee_bps = 50;
    let ix = env.ix_update_config(&env.admin.pubkey(), ok, Some(mallory.pubkey()));
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    let c: Config = env.load(&env.config.clone());
    assert_eq!((c.resale_fee_bps, c.admin), (50, mallory.pubkey()));
}

#[test]
fn treasury_withdrawal() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    sold_block(&mut env, &p, &m, &buyer, 100 * M, 400_000);
    assert_eq!(env.balance(&env.treasury.clone()), 2 * USDC);
    let dest = env.wallet(0);
    let dest_usdc = ata(&dest.pubkey(), &env.usdc);
    let ix = env.ix_withdraw_treasury(&dest.pubkey(), &dest_usdc, USDC);
    expect_err(env.exec(&dest, ix), "WrongAccount");
    let ix = env.ix_withdraw_treasury(&env.admin.pubkey(), &dest_usdc, 2 * USDC);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
    assert_eq!(env.balance(&dest_usdc), 2 * USDC);
}

#[test]
fn model_registry() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let dev = env.wallet(0);
    // The seed must be the hash of the id.
    let h = model_hash("other");
    let mut ix = env.ix_register_model(&admin.pubkey(), "llama", [1; 32], dev.pubkey(), 1_000);
    ix.data[8..40].copy_from_slice(&h);
    assert!(env.exec(&admin, ix).is_err());
    // Developer share is capped by the protocol.
    let ix = env.ix_register_model(&admin.pubkey(), "llama", [1; 32], dev.pubkey(), 5_001);
    expect_err(env.exec(&admin, ix), "DevShareTooHigh");
    // Anyone can register a model; the first registration of an id holds.
    let anyone = env.wallet(0);
    let ix = env.ix_register_model(&anyone.pubkey(), "llama", [1; 32], dev.pubkey(), 1_000);
    env.exec(&anyone, ix).unwrap();
    let ix = env.ix_register_model(&admin.pubkey(), "llama", [2; 32], admin.pubkey(), 0);
    assert!(env.exec(&admin, ix).is_err());
    let key = pda(&[ModelEntry::SEED, &model_hash("llama")]);
    let entry: ModelEntry = env.load(&key);
    assert_eq!((entry.model_id.as_str(), entry.developer, entry.dev_share_bps, entry.weights_hash), ("llama", dev.pubkey(), 1_000, [1; 32]));
    // Only the developer moves its payout or share.
    let ix = env.ix_update_model(&anyone.pubkey(), &key, anyone.pubkey(), 0);
    expect_err(env.exec(&anyone, ix), "WrongAccount");
    let new_dev = env.wallet(0);
    let ix = env.ix_update_model(&dev.pubkey(), &key, new_dev.pubkey(), 2_500);
    env.exec(&dev, ix).unwrap();
    let entry: ModelEntry = env.load(&key);
    assert_eq!((entry.developer, entry.dev_share_bps), (new_dev.pubkey(), 2_500));
}

#[test]
fn provider_bond_lifecycle() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let w = env.wallet(100);
    // Below the protocol minimum bond.
    let ix = env.ix_register_provider(&w.pubkey(), "n", "http://x", w.pubkey(), 9 * USDC);
    expect_err(env.exec(&w, ix), "BondTooSmall");
    let long = "x".repeat(MAX_ENDPOINT + 1);
    let ix = env.ix_register_provider(&w.pubkey(), "n", &long, w.pubkey(), 10 * USDC);
    expect_err(env.exec(&w, ix), "StringTooLong");

    let p = env.provider_with_bond(50);
    assert_eq!(env.balance(&p.bond_vault), 50 * USDC);
    assert_eq!(env.provider(&p.key).score_bps, 5_000, "no record yet: neutral");
    let ix = env.ix_top_up_bond(&p, 25 * USDC);
    env.exec(&p.kp, ix).unwrap();
    env.list(&p, &m.key, 100 * M, 500_000); // locks $10
    let ix = env.ix_withdraw_bond(&p, 66 * USDC);
    expect_err(env.exec(&p.kp, ix), "InsufficientBond");
    let ix = env.ix_withdraw_bond(&p, 65 * USDC);
    env.exec(&p.kp, ix).unwrap();
    let prov = env.provider(&p.key);
    assert_eq!((prov.bond_total, prov.bond_locked), (10 * USDC, 10 * USDC));
    // Someone else's signature cannot move the bond.
    let mallory = env.wallet(10);
    let mut ix = env.ix_withdraw_bond(&p, USDC);
    ix.accounts[0].pubkey = mallory.pubkey();
    assert!(env.exec(&mallory, ix).is_err());

    let ix = env.ix_update_provider(&p, Some("http://127.0.0.1:9100".into()), Some(mallory.pubkey()));
    env.exec(&p.kp, ix).unwrap();
    let prov = env.provider(&p.key);
    assert_eq!((prov.endpoint.as_str(), prov.receipt_signer), ("http://127.0.0.1:9100", mallory.pubkey()));
}

#[test]
fn attestation_rules() {
    let mut env = Env::new();
    let p = env.provider_with_bond(10);
    let att = env.attestor.insecure_clone();
    let good = AttestationInput { latency_ms_sum: 2_000, latency_samples: 2, latency_ms_max: 1_200, probes_ok: 4, probes_total: 4, spot_passed: 2, spot_failed: 0, evidence: [0; 32] };
    let mallory = env.wallet(1);
    let ix = env.ix_attest(&mallory.pubkey(), &p.key, good.clone());
    expect_err(env.exec(&mallory, ix), "WrongAccount");
    let mut bad = good.clone();
    bad.probes_ok = 5;
    let ix = env.ix_attest(&att.pubkey(), &p.key, bad);
    expect_err(env.exec(&att, ix), "InvalidAttestation");
    let ix = env.ix_attest(&att.pubkey(), &p.key, good);
    env.exec(&att, ix).unwrap();
    let prov = env.provider(&p.key);
    assert_eq!((prov.latency_samples, prov.latency_ms_max, prov.probes_total, prov.spot_checks_passed), (2, 1_200, 4, 2));
    // Average 1,000 ms: latency 8,889 bps. Delivery neutral, uptime and spot checks perfect.
    assert_eq!(prov.score_bps, ((5_000u64 * 5_000 + 10_000 * 2_000 + 10_000 * 2_000 + 8_889 * 1_000) / 10_000) as u16);
}
