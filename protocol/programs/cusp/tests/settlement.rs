//! Program v1.1 settlement: settle_batch (P-1), voucher expiry in the Foundation wire format (P-2), and the owner's
//! control of its voucher key (P-16): set and revoke, hourly cap, key expiry, managed mode with a guardian-cancellable
//! lock. Events are read from the CPI inner instructions (P-10).

mod common;

use {
    anchor_lang::prelude::Pubkey,
    common::*,
    cusp::{
        instructions::MAX_BATCH,
        events::{BatchOutcome, BatchSettled, SettlementCancelled, SettlementQueued, SignerChanged, SkipReason, VoucherSettled, VoucherSkipped},
        state::*,
        voucher::voucher_message,
    },
    solana_keypair::Keypair,
    solana_signer::Signer,
};

/// A block sold to `n` buyers, 10M tokens each at $0.30, each with an open channel over all 10M; in the window.
fn batch_market(n: usize) -> (Env, Blk, Vec<Keypair>, Vec<(Pubkey, VoucherKey)>) {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let buyers: Vec<Keypair> = (0..n).map(|_| env.wallet(10)).collect();
    let b = shared_block(&mut env, &p, &m, &buyers, 10 * M, 300_000);
    let chans = buyers.iter().map(|w| env.open(&b, w, 10 * M)).collect();
    env.to_window(&b);
    (env, b, buyers, chans)
}

fn compute_budget(units: u32) -> anchor_lang::solana_program::instruction::Instruction {
    // ComputeBudgetInstruction::SetComputeUnitLimit, encoded by hand to avoid another dependency.
    let mut data = vec![2u8];
    data.extend_from_slice(&units.to_le_bytes());
    anchor_lang::solana_program::instruction::Instruction { program_id: solana_sdk_ids::compute_budget::ID, accounts: vec![], data }
}

#[test]
fn batch_of_fourteen_fits_and_settles() {
    let (mut env, b, _buyers, chans) = batch_market(14);
    let entries: Vec<_> = chans.iter().enumerate().map(|(i, (ch, k))| (k, *ch, (i as u64 + 1) * M / 2, 0i64)).collect();
    let mut ixs = vec![compute_budget(1_400_000)];
    ixs.extend(env.batch_ixs(&b, &entries));
    // Size: 14 vouchers fit a 4,096-byte (v1) transaction; a legacy 1,232-byte transaction takes two, not three.
    let admin = env.admin.pubkey();
    let size = tx_size(&admin, &ixs);
    assert!(size <= 4_096, "14 vouchers take {size} bytes");
    let two: Vec<_> = entries[..2].to_vec();
    let three: Vec<_> = entries[..3].to_vec();
    assert!(tx_size(&admin, &env.batch_ixs(&b, &two)) <= 1_232);
    assert!(tx_size(&admin, &env.batch_ixs(&b, &three)) > 1_232);

    let meta = env.run(&ixs).unwrap();
    assert!(meta.compute_units_consumed < 1_400_000, "14 vouchers used {} CU", meta.compute_units_consumed);
    println!("settle_batch: 14 vouchers, {size} bytes, {} CU", meta.compute_units_consumed);
    let batch = events::<BatchSettled>(&meta);
    assert_eq!(batch.len(), 1, "one event for the whole batch");
    assert_eq!(batch[0].entries.len(), 14);
    assert!(events::<VoucherSkipped>(&meta).is_empty());
    let total: u64 = (1..=14u64).map(|i| i * M / 2).sum();
    assert_eq!(env.block(&b).delivered, total);
    assert_eq!(batch[0].delivered, total, "the block and escrow are written once per batch");
    for (i, e) in batch[0].entries.iter().enumerate() {
        assert_eq!((e.channel, e.outcome), (chans[i].0, BatchOutcome::Settled { delivered: (i as u64 + 1) * M / 2 }));
    }
    for (i, (ch, _)) in chans.iter().enumerate() {
        let c: Channel = env.load(ch);
        assert_eq!(c.settled, (i as u64 + 1) * M / 2);
    }
    // Nothing settles from the shared accounts on this path (P-3): the config and model are not even writable.
    let bix = &ixs[2];
    assert!(bix.accounts.iter().all(|a| !(a.pubkey == env.config || a.pubkey == b.model) || !a.is_writable));
}

#[test]
fn stale_entries_are_skipped_not_fatal() {
    let (mut env, b, buyers, chans) = batch_market(5);
    let (c0, k0) = (&chans[0].0, &chans[0].1);
    // The buyer settles its own latest voucher first, front-running the gateway's batch.
    env.settle_voucher(&b, c0, k0, 4 * M).unwrap();
    // Buyer 3 closes its channel after settling nothing; buyer 4 rotates its key.
    let ix = env.ix_request_close(&b, &buyers[3].pubkey());
    env.exec(&buyers[3], ix).unwrap();
    let t = env.now() + 3_601;
    env.warp(t);
    let ix = env.ix_close_channel(&b, &buyers[3].pubkey());
    env.exec(&buyers[3], ix).unwrap();
    assert!(!env.exists(&chans[3].0));
    let new_key = VoucherKey::new();
    let ix = env.ix_set_signer(&buyers[4].pubkey(), &chans[4].0, new_key.pubkey(), open_policy());
    let meta = env.run_as(&buyers[4], ix).unwrap();
    assert_eq!(events::<SignerChanged>(&meta)[0].signer, new_key.pubkey());

    let now = env.now();
    let entries = vec![
        (k0, *c0, 4 * M, 0),                          // not newer
        (&chans[1].1, chans[1].0, 11 * M, 0),         // more than the deposit
        (&chans[2].1, chans[2].0, 2 * M, now - 1),    // expired
        (&chans[3].1, chans[3].0, M, 0),              // channel closed
        (&chans[4].1, chans[4].0, M, 0),              // old key
        (&chans[1].1, chans[1].0, 3 * M, now + 600),  // settles
    ];
    let meta = env.settle_batch(&b, &entries).unwrap();
    let skipped: Vec<_> = events::<VoucherSkipped>(&meta).iter().map(|e| (e.channel, e.reason)).collect();
    assert_eq!(
        skipped,
        vec![
            (*c0, SkipReason::NotNewer),
            (chans[1].0, SkipReason::ExceedsDeposit),
            (chans[2].0, SkipReason::Expired),
            (chans[3].0, SkipReason::ChannelClosed),
            (chans[4].0, SkipReason::WrongSigner),
        ]
    );
    let settled = &events::<BatchSettled>(&meta)[0].entries;
    assert_eq!((settled.len(), settled[0].channel, settled[0].outcome), (1, chans[1].0, BatchOutcome::Settled { delivered: 3 * M }));
    assert_eq!(env.block(&b).delivered, 7 * M);

    // The same channel twice in one batch: the second entry sees the first one's state.
    let entries = vec![(&chans[1].1, chans[1].0, 5 * M, 0), (&chans[1].1, chans[1].0, 5 * M, 0), (&chans[1].1, chans[1].0, 6 * M, 0)];
    let meta = env.settle_batch(&b, &entries).unwrap();
    assert_eq!(events::<VoucherSkipped>(&meta).len(), 1);
    assert_eq!(env.load::<Channel>(&chans[1].0).settled, 6 * M);
}

#[test]
fn batch_that_does_not_match_its_signatures_fails() {
    let (mut env, b, _buyers, chans) = batch_market(3);
    let e = |i: usize, c: u64| (&chans[i].1, chans[i].0, c, 0i64);

    // Empty and oversized batches.
    let ixs = env.batch_ixs(&b, &[]);
    expect_err(env.run(&ixs).map(|_| ()), "BatchSize");
    let many: Vec<_> = (0..=MAX_BATCH).map(|_| e(0, M)).collect();
    let mut ixs = vec![compute_budget(1_400_000)];
    ixs.extend(env.batch_ixs(&b, &many));
    expect_err(env.run(&ixs).map(|_| ()), "BatchSize");

    // Two vouchers in the instruction data, three signatures in the precompile.
    let mut ixs = env.batch_ixs(&b, &[e(0, M), e(1, M), e(2, M)]);
    ixs[1] = env.ix_settle_batch(&b, &[(chans[0].0, M, 0), (chans[1].0, M, 0)]);
    expect_err(env.run(&ixs).map(|_| ()), "BatchMismatch");

    // An entry whose signed message is for another amount.
    let mut ixs = env.batch_ixs(&b, &[e(0, M), e(1, M)]);
    ixs[1] = env.ix_settle_batch(&b, &[(chans[0].0, M, 0), (chans[1].0, 2 * M, 0)]);
    expect_err(env.run(&ixs).map(|_| ()), "WrongVoucherMessage");

    // A channel vault swapped for another channel's.
    let mut ixs = env.batch_ixs(&b, &[e(0, M), e(1, M)]);
    let v1 = ixs[1].accounts.len() - 1;
    ixs[1].accounts[v1].pubkey = pda(&[Channel::VAULT_SEED, chans[0].0.as_ref()]);
    expect_err(env.run(&ixs).map(|_| ()), "WrongAccount");

    // A channel passed read-only.
    let mut ixs = env.batch_ixs(&b, &[e(0, M)]);
    let c0 = ixs[1].accounts.len() - 2;
    ixs[1].accounts[c0].is_writable = false;
    expect_err(env.run(&ixs).map(|_| ()), "WrongAccount");

    // A precompile entry pointing its message at another instruction (index field not u16::MAX).
    let mut ixs = env.batch_ixs(&b, &[e(0, M), e(1, M)]);
    let entry1_msg_ix = 2 + 14 + 12;
    ixs[0].data[entry1_msg_ix..entry1_msg_ix + 2].copy_from_slice(&0u16.to_le_bytes());
    assert!(env.run(&ixs).is_err());
    // No precompile at all.
    let ixs = env.batch_ixs(&b, &[e(0, M)]);
    expect_err(env.run(&ixs[1..]).map(|_| ()), "MissingSignature");

    // A channel of another block.
    let other = {
        let p = env.provider_with_bond(100);
        let m = env.model("other", 0);
        let w = env.wallet(10);
        let b2 = sold_block(&mut env, &p, &m, &w, 10 * M, 300_000);
        let (ch, k) = env.open(&b2, &w, 10 * M);
        env.to_window(&b2);
        (ch, k)
    };
    let ixs = env.batch_ixs(&b, &[e(0, M), (&other.1, other.0, M, 0)]);
    expect_err(env.run(&ixs).map(|_| ()), "WrongAccount");
    // Nothing above moved anything.
    assert_eq!(env.block(&b).delivered, 0);
}

#[test]
fn voucher_expiry() {
    let (mut env, b, _buyers, chans) = batch_market(1);
    let (ch, k) = (&chans[0].0, &chans[0].1);
    let now = env.now();
    // The signed expiry is part of the message: the same signature with another expiry does not verify.
    let ixs = [ed25519_ix(&k.signing, &voucher_message(ch, M, now + 60)), env.ix_settle_channel_exp(&b, ch, M, now + 120)];
    expect_err(env.exec_many(&env.admin.insecure_clone(), &ixs), "WrongVoucherMessage");
    expect_err(env.settle_voucher_exp(&b, ch, k, M, now - 1), "VoucherExpired");
    env.settle_voucher_exp(&b, ch, k, M, now).unwrap();
    env.settle_voucher_exp(&b, ch, k, 2 * M, now + 60).unwrap();
    // Zero means no expiry.
    let later = now + 30 * DAY - 1_000;
    env.warp(later);
    env.settle_voucher(&b, ch, k, 3 * M).unwrap();
    assert_eq!(env.load::<Channel>(ch).settled, 3 * M);
}

#[test]
fn owner_rotates_and_revokes_its_key() {
    let (mut env, b, buyers, chans) = batch_market(1);
    let (owner, ch, k) = (&buyers[0], &chans[0].0, &chans[0].1);
    env.settle_voucher(&b, ch, k, M).unwrap();
    // Only the owner changes the key.
    let mallory = env.wallet(0);
    let k2 = VoucherKey::new();
    let mut ix = env.ix_set_signer(&owner.pubkey(), ch, k2.pubkey(), open_policy());
    ix.accounts[0].pubkey = mallory.pubkey();
    expect_err(env.exec(&mallory, ix), "WrongAccount");
    let ix = env.ix_revoke_signer(&mallory.pubkey(), ch);
    expect_err(env.exec(&mallory, ix), "WrongAccount");
    // Rotation takes effect at once.
    let ix = env.ix_set_signer(&owner.pubkey(), ch, k2.pubkey(), open_policy());
    env.exec(owner, ix).unwrap();
    expect_err(env.settle_voucher(&b, ch, k, 2 * M), "WrongVoucherSigner");
    env.settle_voucher(&b, ch, &k2, 2 * M).unwrap();
    // Revocation stops everything until a new key is set; it works while the protocol is paused.
    env.pause(true);
    let ix = env.ix_revoke_signer(&owner.pubkey(), ch);
    env.exec(owner, ix).unwrap();
    env.pause(false);
    expect_err(env.settle_voucher(&b, ch, &k2, 3 * M), "SignerRevoked");
    let ix = env.ix_set_signer(&owner.pubkey(), ch, k.pubkey(), open_policy());
    env.exec(owner, ix).unwrap();
    env.settle_voucher(&b, ch, k, 3 * M).unwrap();
}

#[test]
fn hourly_cap_and_key_expiry() {
    let (mut env, b, buyers, chans) = batch_market(1);
    let (owner, ch, k) = (&buyers[0], &chans[0].0, &chans[0].1);
    let key_expiry = env.now() + 2 * 3_600;
    let policy = SignerPolicy { mode: SignerMode::SelfCustody, max_settle_per_hour: 2 * M, signer_expires_at: key_expiry };
    let ix = env.ix_set_signer(&owner.pubkey(), ch, k.pubkey(), policy);
    env.exec(owner, ix).unwrap();
    // A key with an expiry signs only vouchers that expire no later than the key.
    expect_err(env.settle_voucher(&b, ch, k, M), "VoucherOutlivesSigner");
    expect_err(env.settle_voucher_exp(&b, ch, k, M, key_expiry + 1), "VoucherOutlivesSigner");
    // The cap: at most 2M tokens settle per hour window.
    env.settle_voucher_exp(&b, ch, k, M, key_expiry).unwrap();
    env.settle_voucher_exp(&b, ch, k, 2 * M, key_expiry).unwrap();
    expect_err(env.settle_voucher_exp(&b, ch, k, 2 * M + 1, key_expiry), "RateLimited");
    // In a batch the capped entry is skipped instead.
    let meta = env.settle_batch(&b, &[(k, *ch, 3 * M, key_expiry)]).unwrap();
    assert_eq!(events::<VoucherSkipped>(&meta)[0].reason, SkipReason::RateLimited);
    let t = env.now() + 3_600;
    env.warp(t);
    env.settle_voucher_exp(&b, ch, k, 4 * M, key_expiry).unwrap();
    // Past the key's expiry its vouchers are expired too.
    env.warp(key_expiry + 1);
    expect_err(env.settle_voucher_exp(&b, ch, k, 5 * M, key_expiry), "VoucherExpired");
}

#[test]
fn managed_settlement_waits_out_a_cancellable_lock() {
    let (mut env, b, buyers, chans) = batch_market(2);
    let managed = SignerPolicy { mode: SignerMode::Managed, max_settle_per_hour: 0, signer_expires_at: 0 };
    for (w, (ch, k)) in buyers.iter().zip(&chans) {
        let ix = env.ix_set_signer(&w.pubkey(), ch, k.pubkey(), managed);
        env.exec(w, ix).unwrap();
    }
    let (ch, k) = (&chans[0].0, &chans[0].1);
    let provider_before = env.provider(&env.block(&b).provider).bond_total;

    // Accepted, but nothing burns or releases for 24 hours.
    let ixs = [k.voucher(ch, 4 * M), env.ix_settle_channel(&b, ch, 4 * M)];
    let meta = env.run(&ixs).unwrap();
    let q = &events::<SettlementQueued>(&meta)[0];
    assert_eq!((q.cumulative, q.unlocks_at), (4 * M, env.now() + MANAGED_LOCK_SECS));
    let c: Channel = env.load(ch);
    assert_eq!((c.settled, c.pending_cumulative), (0, 4 * M));
    assert_eq!(env.balance(&c.vault), 10 * M);
    assert_eq!(env.block(&b).pending_settlements, 1);
    // A newer voucher waits for the lock; finalize before it is over fails.
    expect_err(env.settle_voucher(&b, ch, k, 5 * M), "SettlementPending");
    let ix = env.ix_finalize_settlement(&b, ch);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "SettlementLocked");

    // The guardian cancels the second channel's queued settlement (say, the service's key leaked).
    let (ch1, k1) = (&chans[1].0, &chans[1].1);
    env.settle_voucher(&b, ch1, k1, 9 * M).unwrap();
    let stranger = env.wallet(0);
    let ix = env.ix_cancel_settlement(&stranger.pubkey(), &b, ch1);
    expect_err(env.exec(&stranger, ix), "NotGuardian");
    let guardian = env.guardian.insecure_clone();
    let ix = env.ix_cancel_settlement(&guardian.pubkey(), &b, ch1);
    let meta = env.run_as(&guardian, ix).unwrap();
    assert_eq!(events::<SettlementCancelled>(&meta)[0].cumulative, 9 * M);
    let c1: Channel = env.load(ch1);
    assert_eq!((c1.settled, c1.pending_cumulative), (0, 0));
    let ix = env.ix_cancel_settlement(&guardian.pubkey(), &b, ch1);
    expect_err(env.exec(&guardian, ix), "NoPendingSettlement");

    // The block cannot settle, and the channel cannot close, while a settlement is pending.
    let end = env.block(&b).window_end + GRACE + 1;
    let ix = env.ix_request_close(&b, &buyers[0].pubkey());
    env.exec(&buyers[0], ix).unwrap();
    env.warp(end);
    let ix = env.ix_close_channel(&b, &buyers[0].pubkey());
    expect_err(env.exec(&buyers[0], ix), "SettlementPending");
    let ix = env.ix_settle_block(&b);
    expect_err(env.exec(&env.admin.insecure_clone(), ix), "SettlementPending");
    // Anyone finalizes once the lock is over, even after the grace period.
    let mut ix = env.ix_finalize_settlement(&b, ch);
    ix.accounts[0].pubkey = stranger.pubkey();
    let meta = env.run_as(&stranger, ix).unwrap();
    assert_eq!(events::<VoucherSettled>(&meta)[0].delivered, 4 * M);
    let c: Channel = env.load(ch);
    assert_eq!((c.settled, env.balance(&c.vault)), (4 * M, 6 * M));
    assert_eq!(env.block(&b).delivered, 4 * M);
    assert!(env.provider(&env.block(&b).provider).bond_total >= provider_before);
    let ix = env.ix_settle_block(&b);
    env.exec(&env.admin.insecure_clone(), ix).unwrap();
}

#[test]
fn largest_batches_stay_inside_the_heap() {
    // Every entry settles, at the cap: 16 burns plus one event.
    let (mut env, b, _buyers, chans) = batch_market(MAX_BATCH);
    let entries: Vec<_> = chans.iter().map(|(ch, k)| (k, *ch, M, 0i64)).collect();
    let mut ixs = vec![compute_budget(1_400_000)];
    ixs.extend(env.batch_ixs(&b, &entries));
    let meta = env.run(&ixs).unwrap();
    assert_eq!(events::<BatchSettled>(&meta)[0].entries.len(), MAX_BATCH);
    // Every entry skipped: one event each.
    let mut ixs = vec![compute_budget(1_400_000)];
    ixs.extend(env.batch_ixs(&b, &entries));
    let meta = env.run(&ixs).unwrap();
    assert_eq!(events::<VoucherSkipped>(&meta).len(), MAX_BATCH);
    assert!(events::<BatchSettled>(&meta)[0].entries.is_empty());
    // Half and half.
    let mixed: Vec<_> = chans.iter().enumerate().map(|(i, (ch, k))| (k, *ch, if i % 2 == 0 { 2 * M } else { M }, 0i64)).collect();
    let mut ixs = vec![compute_budget(1_400_000)];
    ixs.extend(env.batch_ixs(&b, &mixed));
    let meta = env.run(&ixs).unwrap();
    assert_eq!((events::<VoucherSkipped>(&meta).len(), events::<BatchSettled>(&meta)[0].entries.len()), (MAX_BATCH / 2, MAX_BATCH / 2));
}
