//! open_channel, fund_channel, settle_channel (vouchers), request_close_channel, close_channel, report_miss.

mod common;

use {
    common::*,
    cusp::voucher::voucher_message,
    solana_keypair::Keypair,
    solana_signer::Signer,
};

struct Fx {
    env: Env,
    b: Blk,
    buyer: Keypair,
    key: VoucherKey,
    ch: anchor_lang::prelude::Pubkey,
}

/// 100M tokens sold to one buyer at $0.40 and a 60M channel open.
fn fx() -> Fx {
    let mut env = Env::new();
    let m = env.model("llama-3.1-8b-instruct", 0);
    let p = env.provider_with_bond(100);
    let buyer = env.wallet(100);
    let b = sold_block(&mut env, &p, &m, &buyer, 100 * M, 400_000);
    let key = VoucherKey::new();
    let ix = env.ix_open_channel(&b, &buyer.pubkey(), 60 * M, key.pubkey());
    env.exec(&buyer, ix).unwrap();
    let ch = env.channel_key(&b, &buyer.pubkey());
    Fx { env, b, buyer, key, ch }
}

#[test]
fn open_and_fund() {
    let mut f = fx();
    assert_eq!(f.env.balance(&ata(&f.buyer.pubkey(), &f.b.claim_mint)), 40 * M);
    let ix = f.env.ix_fund_channel(&f.b, &f.buyer.pubkey(), 10 * M);
    f.env.exec(&f.buyer, ix).unwrap();
    let c: cusp::state::Channel = f.env.load(&f.ch);
    assert_eq!(c.deposited, 70 * M);
    // Zero amounts and more than held both fail.
    let ix = f.env.ix_fund_channel(&f.b, &f.buyer.pubkey(), 0);
    expect_err(f.env.exec(&f.buyer, ix), "ZeroAmount");
    let ix = f.env.ix_fund_channel(&f.b, &f.buyer.pubkey(), 31 * M);
    assert!(f.env.exec(&f.buyer, ix).is_err());
}

#[test]
fn open_requires_cleared_block() {
    let mut env = Env::new();
    let m = env.model("m", 0);
    let p = env.provider_with_bond(100);
    let b = env.list(&p, &m.key, 10 * M, 300_000);
    let w = env.wallet(10);
    env.create_ata(&w.pubkey(), &b.claim_mint);
    let ix = env.ix_open_channel(&b, &w.pubkey(), 1, w.pubkey());
    expect_err(env.exec(&w, ix), "WrongBlockState");
}

#[test]
fn voucher_settles_and_burns() {
    let mut f = fx();
    let supply = f.env.supply(&f.b.claim_mint);
    f.env.settle_voucher(&f.b, &f.ch, &f.key, 10 * M).unwrap();
    f.env.settle_voucher(&f.b, &f.ch, &f.key, 35 * M).unwrap();
    assert_eq!(f.env.supply(&f.b.claim_mint), supply - 35 * M);
    let c: cusp::state::Channel = f.env.load(&f.ch);
    assert_eq!(c.settled, 35 * M);
    let blk = f.env.block(&f.b);
    assert_eq!(blk.delivered, 35 * M);
    // $14 delivered beyond the $12 advance: $2 released.
    assert_eq!(blk.escrow_released, 2 * USDC);
    assert_eq!(f.env.provider(&blk.provider).vouchers_settled, 2);
}

#[test]
fn double_redeem_fails() {
    let mut f = fx();
    f.env.settle_voucher(&f.b, &f.ch, &f.key, 20 * M).unwrap();
    // The same voucher again, and an older one, are both rejected.
    expect_err(f.env.settle_voucher(&f.b, &f.ch, &f.key, 20 * M), "VoucherNotNewer");
    expect_err(f.env.settle_voucher(&f.b, &f.ch, &f.key, 10 * M), "VoucherNotNewer");
    assert_eq!(f.env.block(&f.b).delivered, 20 * M);
}

#[test]
fn voucher_signature_checks() {
    let mut f = fx();
    // Signed by someone other than the channel signer.
    let other = VoucherKey::new();
    expect_err(f.env.settle_voucher(&f.b, &f.ch, &other, 10 * M), "WrongVoucherSigner");
    // A valid signature over a smaller amount cannot settle a larger one.
    let ixs = [f.key.voucher(&f.ch, 1 * M), f.env.ix_settle_channel(&f.b, &f.ch, 50 * M)];
    expect_err(f.env.exec_many(&f.env.admin.insecure_clone(), &ixs), "WrongVoucherMessage");
    // A voucher for another channel does not transfer.
    let ixs = [ed25519_ix(&f.key.signing, &voucher_message(&f.b.key, 10 * M, 0)), f.env.ix_settle_channel(&f.b, &f.ch, 10 * M)];
    expect_err(f.env.exec_many(&f.env.admin.insecure_clone(), &ixs), "WrongVoucherMessage");
    // No signature instruction at all.
    let ix = f.env.ix_settle_channel(&f.b, &f.ch, 10 * M);
    expect_err(f.env.exec(&f.env.admin.insecure_clone(), ix), "MissingSignature");
    // More than the deposit.
    expect_err(f.env.settle_voucher(&f.b, &f.ch, &f.key, 61 * M), "VoucherExceedsDeposit");
}

#[test]
fn settle_after_grace_fails() {
    let mut f = fx();
    let end = f.env.block(&f.b).window_end;
    f.env.warp(end + GRACE);
    f.env.settle_voucher(&f.b, &f.ch, &f.key, 5 * M).unwrap();
    f.env.warp(end + GRACE + 1);
    expect_err(f.env.settle_voucher(&f.b, &f.ch, &f.key, 6 * M), "GraceOver");
}

#[test]
fn close_after_dispute_returns_unserved_claims() {
    let mut f = fx();
    f.env.settle_voucher(&f.b, &f.ch, &f.key, 15 * M).unwrap();
    let ix = f.env.ix_close_channel(&f.b, &f.buyer.pubkey());
    expect_err(f.env.exec(&f.buyer, ix), "ChannelNotClosable");
    let ix = f.env.ix_request_close(&f.b, &f.buyer.pubkey());
    f.env.exec(&f.buyer, ix).unwrap();
    let ix = f.env.ix_request_close(&f.b, &f.buyer.pubkey());
    expect_err(f.env.exec(&f.buyer, ix), "ChannelClosing");
    // During the dispute period the provider can still settle its latest voucher; the buyer cannot add funds.
    f.env.settle_voucher(&f.b, &f.ch, &f.key, 25 * M).unwrap();
    let ix = f.env.ix_fund_channel(&f.b, &f.buyer.pubkey(), M);
    expect_err(f.env.exec(&f.buyer, ix), "ChannelClosing");
    let ix = f.env.ix_close_channel(&f.b, &f.buyer.pubkey());
    expect_err(f.env.exec(&f.buyer, ix), "ChannelNotClosable");
    let t = f.env.now() + 3_600;
    f.env.warp(t);
    let ix = f.env.ix_close_channel(&f.b, &f.buyer.pubkey());
    f.env.exec(&f.buyer, ix).unwrap();
    assert!(!f.env.exists(&f.ch));
    assert_eq!(f.env.balance(&ata(&f.buyer.pubkey(), &f.b.claim_mint)), 75 * M, "40M never deposited + 35M unserved");
    // Reopen later with the returned claims.
    let ix = f.env.ix_open_channel(&f.b, &f.buyer.pubkey(), 5 * M, f.key.pubkey());
    f.env.exec(&f.buyer, ix).unwrap();
}

#[test]
fn report_miss_rules() {
    let mut f = fx();
    let att = f.env.attestor.insecure_clone();
    // Only the attestor.
    let mallory = f.env.wallet(1);
    let ix = f.env.ix_report_miss(&mallory.pubkey(), &f.b, &f.ch, M);
    expect_err(f.env.exec(&mallory, ix), "WrongAccount");
    f.env.settle_voucher(&f.b, &f.ch, &f.key, 50 * M).unwrap();
    // Cannot exceed what is unserved in the channel.
    let ix = f.env.ix_report_miss(&att.pubkey(), &f.b, &f.ch, 11 * M);
    expect_err(f.env.exec(&att, ix), "MissExceedsBalance");
    let ix = f.env.ix_report_miss(&att.pubkey(), &f.b, &f.ch, 10 * M);
    f.env.exec(&att, ix).unwrap();
    // Missed tokens can no longer be settled as delivered.
    expect_err(f.env.settle_voucher(&f.b, &f.ch, &f.key, 51 * M), "VoucherExceedsDeposit");
    let p = f.env.provider(&f.env.block(&f.b).provider);
    assert_eq!(p.tokens_missed, 10 * M);
    // 50 delivered of 60 called: delivery 83.33%, everything else neutral.
    assert_eq!(p.score_bps, 4_166 + 1_000 + 1_000 + 500);
    // A channel with a pending refund cannot close before settlement.
    let ix = f.env.ix_request_close(&f.b, &f.buyer.pubkey());
    f.env.exec(&f.buyer, ix).unwrap();
    let t = f.env.now() + 3_600;
    f.env.warp(t);
    let ix = f.env.ix_close_channel(&f.b, &f.buyer.pubkey());
    expect_err(f.env.exec(&f.buyer, ix), "RefundPending");
}
