//! register_model, update_model, verify_model, claim_dev_fees, register_provider, top_up_bond, withdraw_bond,
//! update_provider, attest_provider. Governance instructions are in governance.rs.

mod common;

use {
    common::*,
    anchor_lang::prelude::Pubkey,
    cusp::{math::model_hash, state::*, AttestationInput},
    solana_keypair::Keypair,
    solana_signer::Signer,
};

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
fn squatted_model_earns_nothing_until_verified() {
    // Fixed: anyone could register a popular model id under their own address and collect its developer's share
    // of every fee. The share is now paid only on models the admin has verified.
    let mut env = Env::new();
    let squatter = env.wallet(0);
    let key = pda(&[ModelEntry::SEED, &model_hash("popular-model")]);
    let ix = env.ix_register_model(&squatter.pubkey(), "popular-model", [1; 32], squatter.pubkey(), 5_000);
    env.exec(&squatter, ix).unwrap();
    let ix = env.ix_verify_model(&squatter.pubkey(), &key, true);
    expect_err(env.exec(&squatter, ix), "NotAdmin");
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let m = Model { key, developer: squatter.insecure_clone(), dev_usdc: ata(&squatter.pubkey(), &env.usdc) };
    sold_block(&mut env, &p, &m, &buyer, 100 * M, 400_000);
    let entry: ModelEntry = env.load(&key);
    assert_eq!((entry.verified, entry.dev_owed), (false, 0));
    let ix = env.ix_claim_dev_fees(&key, &m.dev_usdc);
    expect_err(env.exec(&squatter, ix), "NothingToClaim");
    assert_eq!(env.balance(&env.treasury.clone()), 2 * USDC, "the whole fee stays with the protocol");
}

#[test]
fn developer_fees_are_pulled_by_the_developer_only() {
    let mut env = Env::new();
    let m = env.model("m", 5_000);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    sold_block(&mut env, &p, &m, &buyer, 100 * M, 400_000);
    let entry: ModelEntry = env.load(&m.key);
    assert_eq!(entry.dev_owed, USDC, "half of the $2 fee");
    // The claim can only pay an account the developer owns.
    let mallory = env.wallet(0);
    let ix = env.ix_claim_dev_fees(&m.key, &ata(&mallory.pubkey(), &env.usdc));
    expect_err(env.exec(&mallory, ix), "WrongAccount");
    // Moving the payout address clears verification, so a hijacked developer key cannot redirect fees unchecked.
    let new_dev = env.wallet(0);
    let ix = env.ix_update_model(&m.developer.pubkey(), &m.key, new_dev.pubkey(), 5_000);
    env.exec(&m.developer.insecure_clone(), ix).unwrap();
    let entry: ModelEntry = env.load(&m.key);
    assert!(!entry.verified);
    let ix = env.ix_claim_dev_fees(&m.key, &ata(&new_dev.pubkey(), &env.usdc));
    env.exec(&mallory, ix).unwrap();
    assert_eq!(env.usdc_of(&new_dev.pubkey()), USDC, "fees already accrued follow the developer record");
    let ix = env.ix_claim_dev_fees(&m.key, &ata(&new_dev.pubkey(), &env.usdc));
    expect_err(env.exec(&mallory, ix), "NothingToClaim");
}

#[test]
fn provider_bond_lifecycle() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let w = env.wallet(100);
    // Below the protocol minimum bond.
    let ix = env.ix_register_provider(&w.pubkey(), "n", [1; 32], vec![w.pubkey()], 9 * USDC);
    expect_err(env.exec(&w, ix), "BondTooSmall");
    let long = "x".repeat(MAX_NAME + 1);
    let ix = env.ix_register_provider(&w.pubkey(), &long, [1; 32], vec![w.pubkey()], 10 * USDC);
    expect_err(env.exec(&w, ix), "StringTooLong");
    // At most MAX_RECEIPT_SIGNERS receipt keys.
    let ix = env.ix_register_provider(&w.pubkey(), "n", [1; 32], vec![w.pubkey(); MAX_RECEIPT_SIGNERS + 1], 10 * USDC);
    expect_err(env.exec(&w, ix), "TooManySigners");

    let p = env.provider_with_bond(50);
    assert_eq!(env.balance(&p.bond_vault), 50 * USDC);
    assert_eq!(env.provider(&p.key).score_bps, 5_000, "no record yet: neutral");
    let ix = env.ix_top_up_bond(&p, 25 * USDC);
    env.exec(&p.kp, ix).unwrap();
    env.list(&p, &m.key, 100 * M, 500_000); // locks $17.50
    let ix = env.ix_withdraw_bond(&p, 57_500_001);
    expect_err(env.exec(&p.kp, ix), "InsufficientBond");
    let ix = env.ix_withdraw_bond(&p, 57_500_000);
    env.exec(&p.kp, ix).unwrap();
    let prov = env.provider(&p.key);
    assert_eq!((prov.bond_total, prov.bond_locked), (17_500_000, 17_500_000));
    // Someone else's signature cannot move the bond.
    let mallory = env.wallet(10);
    let mut ix = env.ix_withdraw_bond(&p, USDC);
    ix.accounts[0].pubkey = mallory.pubkey();
    assert!(env.exec(&mallory, ix).is_err());

    // P-8: the manifest hash, the receipt keys (several nodes; rotation) and the statement key change together or
    // one at a time. Only the provider's authority can change them.
    let k2 = Keypair::new().pubkey();
    let ix = env.ix_update_provider(&p, Some([8; 32]), Some(vec![p.kp.pubkey(), k2]), Some(k2));
    let mut forged = ix.clone();
    forged.accounts[0].pubkey = mallory.pubkey();
    assert!(env.exec(&mallory, forged).is_err());
    env.exec(&p.kp, ix).unwrap();
    let prov = env.provider(&p.key);
    assert_eq!((prov.manifest_hash, prov.statement_signer), ([8; 32], k2));
    assert!(prov.has_receipt_signer(&p.kp.pubkey()) && prov.has_receipt_signer(&k2) && !prov.has_receipt_signer(&mallory.pubkey()));
    assert!(!prov.has_receipt_signer(&Pubkey::default()), "an empty slot is never a signer");
    let ix = env.ix_update_provider(&p, None, Some(vec![k2]), None);
    env.exec(&p.kp, ix).unwrap();
    let prov = env.provider(&p.key);
    assert!(!prov.has_receipt_signer(&p.kp.pubkey()) && prov.has_receipt_signer(&k2), "a rotated-out key is gone");
    assert_eq!(prov.manifest_hash, [8; 32], "untouched fields stay");
    let ix = env.ix_update_provider(&p, None, Some(vec![k2; MAX_RECEIPT_SIGNERS + 1]), None);
    expect_err(env.exec(&p.kp, ix), "TooManySigners");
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
