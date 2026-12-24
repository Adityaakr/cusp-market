mod common;

use {
    anchor_lang::prelude::Pubkey,
    common::*,
    cusp::{events::*, state::*},
    solana_keypair::Keypair,
    solana_signer::Signer,
};

#[test]
fn register_provider_in_one_transaction_and_refuse_under_stake() {
    let mut env = Env::new();
    let kp = env.wallet(100);
    let ix = env.ix_register_provider(&kp.pubkey(), "node", "", 10 * USDC - 1);
    expect_err(env.exec(&kp, ix), "StakeTooSmall");

    let ix = env.ix_register_provider(&kp.pubkey(), "", "", 10 * USDC);
    expect_err(env.exec(&kp, ix), "InvalidString");

    let rkey = Keypair::new();
    let ixs = [env.ix_register_provider(&kp.pubkey(), "node-a", "https://a.example/.well-known/cusp-node.json", 25 * USDC), env.ix_add_receipt_key(&kp.pubkey(), &rkey.pubkey())];
    env.exec_with(&kp, &[&kp, &rkey], &ixs).unwrap();
    let p = env.provider(&kp.pubkey());
    assert_eq!(p.status, ProviderStatus::Registered);
    assert_eq!((p.stake, p.receipt_keys), (25 * USDC, 1));
    assert_eq!(env.balance(&stake_vault_pda(&kp.pubkey())), 25 * USDC);
    assert_eq!(env.usdc_of(&kp.pubkey()), 75 * USDC);
    let rk: ReceiptKey = env.load(&rkey_pda(&rkey.pubkey()));
    assert_eq!((rk.provider, rk.key), (kp.pubkey(), rkey.pubkey()));
    assert_eq!(env.config_account().providers, 1);

    // One provider per authority.
    let ix = env.ix_register_provider(&kp.pubkey(), "again", "", 10 * USDC);
    assert!(env.exec(&kp, ix).is_err());
}

#[test]
fn receipt_key_belongs_to_one_provider_and_must_sign() {
    let mut env = Env::new();
    let a = env.provider_with_stake(10);
    let b = env.provider_with_stake(10);

    // B cannot take A's key, even with A's key signing (the PDA exists).
    let ix = env.ix_add_receipt_key(&b.authority(), &a.rkey.pubkey());
    assert!(env.exec_with(&b.kp, &[&b.kp, &a.rkey], &[ix]).is_err());
    assert_eq!(env.load::<ReceiptKey>(&rkey_pda(&a.rkey.pubkey())).provider, a.authority());

    // A key that does not sign cannot be registered (no squatting a node's public key).
    let fresh = Keypair::new();
    let mut ix = env.ix_add_receipt_key(&b.authority(), &fresh.pubkey());
    for m in ix.accounts.iter_mut() {
        if m.pubkey == fresh.pubkey() {
            m.is_signer = false;
        }
    }
    assert!(env.exec(&b.kp, ix).is_err());

    // Only the owner removes it; after removal another provider may register it.
    let ix = env.ix_remove_receipt_key(&b.authority(), &a.rkey.pubkey());
    expect_err(env.exec(&b.kp, ix), "NotProvider");
    let ix = env.ix_remove_receipt_key(&a.authority(), &a.rkey.pubkey());
    env.exec(&a.kp, ix).unwrap();
    assert!(!env.exists(&rkey_pda(&a.rkey.pubkey())));
    assert_eq!(env.provider(&a.authority()).receipt_keys, 0);
    let ix = env.ix_add_receipt_key(&b.authority(), &a.rkey.pubkey());
    env.exec_with(&b.kp, &[&b.kp, &a.rkey], &[ix]).unwrap();
    assert_eq!(env.provider(&b.authority()).receipt_keys, 2);

    // At most eight keys.
    for _ in 2..MAX_RECEIPT_KEYS {
        let k = Keypair::new();
        let ix = env.ix_add_receipt_key(&b.authority(), &k.pubkey());
        env.exec_with(&b.kp, &[&b.kp, &k], &[ix]).unwrap();
    }
    let k = Keypair::new();
    let ix = env.ix_add_receipt_key(&b.authority(), &k.pubkey());
    expect_err(env.exec_with(&b.kp, &[&b.kp, &k], &[ix]), "TooManyReceiptKeys");
}

#[test]
fn offers_version_on_every_change_and_require_a_registered_model() {
    let mut env = Env::new();
    let root = [7u8; 32];
    let p = env.provider_with_stake(10);

    let ix = env.ix_upsert_offer(&p.authority(), root, terms(100_000, 400_000));
    assert!(env.exec(&p.kp, ix).is_err(), "no offer for an unregistered model");
    env.model(root, "qwen/qwen3-8b");

    let mut bad = terms(100_000, 400_000);
    bad.price_cached = 100_001;
    let ix = env.ix_upsert_offer(&p.authority(), root, bad);
    expect_err(env.exec(&p.kp, ix), "InvalidOffer");
    let mut bad = terms(100_000, 400_000);
    bad.max_output = 40_000;
    let ix = env.ix_upsert_offer(&p.authority(), root, bad);
    expect_err(env.exec(&p.kp, ix), "InvalidOffer");

    let ix = env.ix_upsert_offer(&p.authority(), root, terms(100_000, 400_000));
    let meta = env.run_as(&p.kp, ix).unwrap();
    let ev = events::<OfferUpserted>(&meta);
    assert_eq!((ev[0].version, ev[0].price_out, ev[0].active), (1, 400_000, true));
    let o: Offer = env.load(&offer_pda(&p.authority(), &root));
    assert_eq!((o.version, o.active, o.price_in, o.price_cached), (1, true, 100_000, 50_000));
    assert_eq!(env.provider(&p.authority()).offers, 1);

    let ix = env.ix_upsert_offer(&p.authority(), root, terms(80_000, 300_000));
    env.exec(&p.kp, ix).unwrap();
    let o: Offer = env.load(&offer_pda(&p.authority(), &root));
    assert_eq!((o.version, o.price_in), (2, 80_000));

    // Closing bumps the version too, and reopening never reuses a number.
    let ix = env.ix_close_offer(&p.authority(), root);
    env.exec(&p.kp, ix).unwrap();
    let o: Offer = env.load(&offer_pda(&p.authority(), &root));
    assert_eq!((o.version, o.active), (3, false));
    assert_eq!(env.provider(&p.authority()).offers, 0);
    let ix = env.ix_close_offer(&p.authority(), root);
    expect_err(env.exec(&p.kp, ix), "OfferClosed");
    let ix = env.ix_upsert_offer(&p.authority(), root, terms(80_000, 300_000));
    env.exec(&p.kp, ix).unwrap();
    let o: Offer = env.load(&offer_pda(&p.authority(), &root));
    assert_eq!((o.version, o.active), (4, true));
    assert_eq!(env.provider(&p.authority()).offers, 1);

    // A suspended provider cannot post prices.
    let ix = env.ix_set_provider_status(&env.attestor.pubkey(), &p.authority(), ProviderStatus::Suspended);
    env.exec(&env.attestor.insecure_clone(), ix).unwrap();
    let ix = env.ix_upsert_offer(&p.authority(), root, terms(70_000, 300_000));
    expect_err(env.exec(&p.kp, ix), "ProviderClosed");
}

#[test]
fn unbonding_timing_and_exit_status() {
    let mut env = Env::new();
    let p = env.provider_with_stake(30);
    let a = p.authority();

    let ix = env.ix_request_unstake(&a, 31 * USDC);
    expect_err(env.exec(&p.kp, ix), "InsufficientStake");
    let ix = env.ix_withdraw_stake(&a);
    expect_err(env.exec(&p.kp, ix), "NothingUnbonding");

    // 15 of 30 out: still above the 10 minimum, still listed.
    let ix = env.ix_request_unstake(&a, 15 * USDC);
    env.exec(&p.kp, ix).unwrap();
    let pr = env.provider(&a);
    assert_eq!((pr.stake, pr.unbonding_amount, pr.status), (15 * USDC, 15 * USDC, ProviderStatus::Registered));
    assert_eq!(pr.unbonding_at, env.now() + UNBONDING);

    env.advance(UNBONDING - 1);
    let ix = env.ix_withdraw_stake(&a);
    expect_err(env.exec(&p.kp, ix), "StillUnbonding");

    // A second request adds to the amount and restarts the clock; dropping below the minimum means Exiting.
    let ix = env.ix_request_unstake(&a, 10 * USDC);
    env.exec(&p.kp, ix).unwrap();
    let pr = env.provider(&a);
    assert_eq!((pr.stake, pr.unbonding_amount, pr.status), (5 * USDC, 25 * USDC, ProviderStatus::Exiting));
    env.advance(1);
    let ix = env.ix_withdraw_stake(&a);
    expect_err(env.exec(&p.kp, ix), "StillUnbonding");

    // An attestor cannot re-admit an exiting provider; only suspend it.
    let att = env.attestor.insecure_clone();
    let ix = env.ix_set_provider_status(&att.pubkey(), &a, ProviderStatus::Active);
    expect_err(env.exec(&att, ix), "InvalidStatus");

    env.advance(UNBONDING);
    let before = env.usdc_of(&a);
    let ix = env.ix_withdraw_stake(&a);
    env.exec(&p.kp, ix).unwrap();
    assert_eq!(env.usdc_of(&a) - before, 25 * USDC);
    assert_eq!(env.balance(&stake_vault_pda(&a)), 5 * USDC);
    assert_eq!(env.provider(&a).unbonding_amount, 0);

    // Topping back up to the minimum returns it to Registered (admission again).
    let ix = env.ix_add_stake(&a, 5 * USDC);
    env.exec(&p.kp, ix).unwrap();
    let pr = env.provider(&a);
    assert_eq!((pr.stake, pr.status), (10 * USDC, ProviderStatus::Registered));
}

#[test]
fn status_is_set_by_attestors_only() {
    let mut env = Env::new();
    let p = env.provider_with_stake(10);
    let att = env.attestor.insecure_clone();

    let ix = env.ix_set_provider_status(&p.authority(), &p.authority(), ProviderStatus::Active);
    expect_err(env.exec(&p.kp, ix), "NotAttestor");
    let ix = env.ix_set_provider_status(&att.pubkey(), &p.authority(), ProviderStatus::Exiting);
    expect_err(env.exec(&att, ix), "InvalidStatus");

    let ix = env.ix_set_provider_status(&att.pubkey(), &p.authority(), ProviderStatus::Probation);
    let meta = env.run_as(&att, ix).unwrap();
    let ev = events::<ProviderStatusSet>(&meta);
    assert_eq!((ev[0].status, ev[0].reason_hash, ev[0].by), (ProviderStatus::Probation, [3; 32], att.pubkey()));
    assert_eq!(env.provider(&p.authority()).status, ProviderStatus::Probation);

    // Operator records the leg-2 channel; nobody else can.
    let ch = Pubkey::new_unique();
    let ix = env.ix_set_leg2_channel(&p.authority(), &p.authority(), ch);
    expect_err(env.exec(&p.kp, ix), "NotOperator");
    let op = env.operator.insecure_clone();
    let ix = env.ix_set_leg2_channel(&op.pubkey(), &p.authority(), ch);
    env.exec(&op, ix).unwrap();
    assert_eq!(env.provider(&p.authority()).leg2_channel, ch);

    // The provider edits its own listing fields.
    let ix = env.ix_update_provider(&p.authority(), Some("renamed".into()), None, Some(ch));
    env.exec(&p.kp, ix).unwrap();
    let pr = env.provider(&p.authority());
    assert_eq!((pr.name.as_str(), pr.agent_asset), ("renamed", ch));
}

#[test]
fn models_register_once_per_manifest_with_a_vault() {
    let mut env = Env::new();
    let root = [4u8; 32];
    let payer = env.wallet(0);
    let ix = env.ix_register_model(&payer.pubkey(), model_args(root, "Qwen/Qwen3-8B"));
    expect_err(env.exec(&payer, ix), "InvalidSlug");
    let mut bad = model_args(root, "qwen/qwen3-8b");
    bad.licence_class = 9;
    let ix = env.ix_register_model(&payer.pubkey(), bad);
    expect_err(env.exec(&payer, ix), "InvalidLicence");

    let ix = env.ix_register_model(&payer.pubkey(), model_args(root, "qwen/qwen3-8b"));
    let meta = env.run_as(&payer, ix).unwrap();
    assert_eq!(events::<ModelRegistered>(&meta)[0].slug, "qwen/qwen3-8b");
    let m: ModelEntry = env.load(&model_pda(&root));
    assert_eq!((m.slug.as_str(), m.claim.state, m.registered_by), ("qwen/qwen3-8b", ClaimState::Unclaimed, payer.pubkey()));
    let v: DevVault = env.load(&dev_vault_pda(&root));
    assert_eq!(v.vault, dev_vault_usdc(&root));
    assert_eq!(v.bucket_secs, SWEEP / 12);
    assert_eq!(env.config_account().models, 1);

    // The same manifest cannot be registered twice, under any slug.
    let ix = env.ix_register_model(&payer.pubkey(), model_args(root, "someone/else"));
    assert!(env.exec(&payer, ix).is_err());

    // A quantized build points at its base.
    let mut q = model_args([5; 32], "qwen/qwen3-8b");
    q.quantization = "int4".into();
    q.base_manifest = root;
    let ix = env.ix_register_model(&payer.pubkey(), q);
    env.exec(&payer, ix).unwrap();
    assert_eq!(env.load::<ModelEntry>(&model_pda(&[5; 32])).base_manifest, root);
}

#[test]
fn the_claim_verifier_corrects_a_squatted_model_entry() {
    let mut env = Env::new();
    let root = [6u8; 32];
    let squatter = env.wallet(0);
    let mut wrong = model_args(root, "evil/not-qwen");
    wrong.hf_repo = "evil/not-qwen".into();
    let ix = env.ix_register_model(&squatter.pubkey(), wrong);
    env.exec(&squatter, ix).unwrap();

    let ix = env.ix_correct_model(&squatter.pubkey(), model_args(root, "qwen/qwen3-8b"));
    expect_err(env.exec(&squatter, ix), "NotClaimVerifier");
    let cv = env.claim_verifier.insecure_clone();
    let ix = env.ix_correct_model(&cv.pubkey(), model_args([7; 32], "qwen/qwen3-8b"));
    assert!(env.exec(&cv, ix).is_err(), "the root never changes");
    let ix = env.ix_correct_model(&cv.pubkey(), model_args(root, "qwen/qwen3-8b"));
    let meta = env.run_as(&cv, ix).unwrap();
    assert_eq!(events::<ModelUpdated>(&meta)[0].slug, "qwen/qwen3-8b");
    let m: ModelEntry = env.load(&model_pda(&root));
    assert_eq!((m.slug.as_str(), m.hf_repo.as_str(), m.registered_by), ("qwen/qwen3-8b", "Qwen/Qwen3-8B", squatter.pubkey()));
}

#[test]
fn a_suspended_provider_cannot_be_readmitted_without_its_stake() {
    let mut env = Env::new();
    let p = env.provider_with_stake(10);
    let a = p.authority();
    let att = env.attestor.insecure_clone();

    // Suspended, then everything unstaked: the status stays Suspended, with nothing left at stake.
    let ix = env.ix_set_provider_status(&att.pubkey(), &a, ProviderStatus::Suspended);
    env.exec(&att, ix).unwrap();
    let ix = env.ix_request_unstake(&a, 10 * USDC);
    env.exec(&p.kp, ix).unwrap();
    assert_eq!((env.provider(&a).stake, env.provider(&a).status), (0, ProviderStatus::Suspended));

    for s in [ProviderStatus::Active, ProviderStatus::Probation, ProviderStatus::Registered] {
        let ix = env.ix_set_provider_status(&att.pubkey(), &a, s);
        expect_err(env.exec(&att, ix), "StakeTooSmall");
    }

    // With the stake back it can be admitted again.
    env.advance(UNBONDING);
    let ix = env.ix_withdraw_stake(&a);
    env.exec(&p.kp, ix).unwrap();
    let ix = env.ix_add_stake(&a, 10 * USDC);
    env.exec(&p.kp, ix).unwrap();
    let ix = env.ix_set_provider_status(&att.pubkey(), &a, ProviderStatus::Active);
    env.exec(&att, ix).unwrap();
    assert_eq!(env.provider(&a).status, ProviderStatus::Active);
}

/// The same instruction against `mint`: the payer's token account and the mint (accounts 4 and 5 of
/// `register_provider` and of the stake instructions).
fn in_mint(mut ix: anchor_lang::solana_program::instruction::Instruction, owner: &Pubkey, mint: &Pubkey) -> anchor_lang::solana_program::instruction::Instruction {
    ix.accounts[4].pubkey = ata(owner, mint);
    ix.accounts[5].pubkey = *mint;
    ix
}

#[test]
fn providers_stake_in_a_second_mint_the_admin_allowed() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let circle = env.create_mint(6);
    let kp = env.wallet(5);
    let a = kp.pubkey();
    let acct = env.create_ata(&a, &circle);
    let mint_ix = anchor_spl::token::spl_token::instruction::mint_to(&anchor_spl::token::spl_token::id(), &circle, &acct, &admin.pubkey(), &[], 50 * USDC).unwrap();
    send(&mut env.svm, &admin, &[&admin], &[mint_ix]).unwrap();
    let allowed = pda(&[b"stake_mint", circle.as_ref()]);
    let register = |env: &Env, name_the_mint: bool| {
        let mut ix = in_mint(env.ix_register_provider(&a, "circle-node", "", 20 * USDC), &a, &circle);
        if name_the_mint {
            ix.accounts.push(anchor_lang::prelude::AccountMeta::new_readonly(allowed, false));
        }
        ix
    };

    // Not allowed yet.
    for named in [false, true] {
        let ix = register(&env, named);
        expect_err(env.exec(&kp, ix), "InvalidMint");
    }
    // Only the admin allows a mint, and only a 6-decimal one.
    let ix = env.ix_allow_stake_mint(&a, circle);
    expect_err(env.exec(&kp, ix), "NotAdmin");
    let nine = env.create_mint(9);
    let ix = env.ix_allow_stake_mint(&admin.pubkey(), nine);
    expect_err(env.exec(&admin, ix), "InvalidMint");
    let ix = env.ix_allow_stake_mint(&admin.pubkey(), circle);
    let meta = env.run_as(&admin, ix).unwrap();
    assert_eq!(events::<StakeMintSet>(&meta).len(), 1);

    // Allowed: a registration that names the mint's StakeMint account stakes in it.
    let ix = register(&env, false);
    expect_err(env.exec(&kp, ix), "InvalidMint");
    let ix = register(&env, true);
    env.exec(&kp, ix).unwrap();
    assert_eq!((env.balance(&stake_vault_pda(&a)), env.provider(&a).stake), (20 * USDC, 20 * USDC));
    assert_eq!(env.balance(&acct), 30 * USDC);

    // Stake moves stay in the vault's mint: the settlement mint is refused against this vault.
    let ix = env.ix_add_stake(&a, USDC);
    expect_err(env.exec(&kp, ix), "InvalidMint");
    // Disallowing the mint stops new registrations only; this provider keeps staking and withdrawing in it.
    let ix = env.ix_disallow_stake_mint(&admin.pubkey(), circle);
    env.exec(&admin, ix).unwrap();
    assert!(!env.exists(&allowed));
    let ix = in_mint(env.ix_add_stake(&a, 5 * USDC), &a, &circle);
    env.exec(&kp, ix).unwrap();
    assert_eq!(env.provider(&a).stake, 25 * USDC);
    let ix = in_mint(env.ix_request_unstake(&a, 25 * USDC), &a, &circle);
    env.exec(&kp, ix).unwrap();
    env.advance(UNBONDING);
    let ix = in_mint(env.ix_withdraw_stake(&a), &a, &circle);
    env.exec(&kp, ix).unwrap();
    assert_eq!(env.balance(&acct), 50 * USDC);
    assert_eq!(env.usdc_of(&a), 5 * USDC, "the settlement-mint balance never moved");
}
