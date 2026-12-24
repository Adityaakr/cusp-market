mod common;

use {
    anchor_lang::prelude::AccountMeta,
    common::*,
    cusp::{events::*, state::*, FundEntry},
    solana_signer::Signer,
};

const A: [u8; 32] = [0xA1; 32];
const B: [u8; 32] = [0xB2; 32];

fn entries(a: u64, b: u64) -> Vec<FundEntry> {
    vec![FundEntry { manifest_root: A, amount: a }, FundEntry { manifest_root: B, amount: b }]
}

#[test]
fn fund_dev_vaults_moves_exact_amounts_against_a_usage_root() {
    let mut env = Env::new();
    env.model(A, "qwen/qwen3-8b");
    env.model(B, "openai/gpt-oss-20b");
    let source = env.operator_vault(100);
    let op = env.operator.insecure_clone();
    let epoch = env.today() - 1;

    // A usage root must be anchored first.
    let ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, epoch, 3 * USDC, entries(USDC, 2 * USDC));
    assert!(env.exec(&op, ix).is_err());
    env.anchor_usage(epoch, &[(A, USDC), (B, 2 * USDC)]);

    // The declared total must equal the entries.
    let ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, epoch, 3 * USDC - 1, entries(USDC, 2 * USDC));
    expect_err(env.exec(&op, ix), "TotalMismatch");
    let ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, epoch, 3 * USDC + 1, entries(USDC, 2 * USDC));
    expect_err(env.exec(&op, ix), "TotalMismatch");

    // Only the operator, and only with each entry's own vault accounts.
    let stranger = env.wallet(100);
    let s_src = ata(&stranger.pubkey(), &env.usdc);
    let ix = env.ix_fund_dev_vaults(&stranger.pubkey(), &s_src, epoch, 3 * USDC, entries(USDC, 2 * USDC));
    expect_err(env.exec(&stranger, ix), "NotOperator");
    let mut ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, epoch, 3 * USDC, entries(USDC, 2 * USDC));
    let n = ix.accounts.len();
    ix.accounts.swap(n - 1, n - 3);
    expect_err(env.exec(&op, ix), "EntryAccountsMismatch");
    let mut ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, epoch, 3 * USDC, entries(USDC, 2 * USDC));
    ix.accounts.pop();
    expect_err(env.exec(&op, ix), "EntryAccountsMismatch");
    let mut ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, epoch, 3 * USDC, entries(USDC, 2 * USDC));
    let last = ix.accounts.pop().unwrap();
    ix.accounts.push(AccountMeta::new(env.pool_vault, false));
    assert_ne!(last.pubkey, env.pool_vault);
    expect_err(env.exec(&op, ix), "EntryAccountsMismatch");

    let ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, epoch, 3 * USDC, entries(USDC, 2 * USDC));
    let meta = env.run_as(&op, ix).unwrap();
    let ev = events::<DevVaultsFunded>(&meta);
    assert_eq!((ev[0].epoch, ev[0].total, ev[0].entries, ev[0].from_pool), (epoch, 3 * USDC, 2, false));
    assert_eq!(env.balance(&dev_vault_usdc(&A)), USDC);
    assert_eq!(env.balance(&dev_vault_usdc(&B)), 2 * USDC);
    assert_eq!(env.balance(&source), 97 * USDC);
    assert_eq!(env.load::<EpochAnchor>(&anchor_pda(AnchorKind::Usage, epoch)).funded, 3 * USDC);
    let v: DevVault = env.load(&dev_vault_pda(&A));
    assert_eq!((v.accrued, v.last_funded_epoch), (USDC, epoch));

    // Each epoch funds a vault once.
    let ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, epoch, USDC, vec![FundEntry { manifest_root: A, amount: USDC }]);
    expect_err(env.exec(&op, ix), "AlreadyFunded");

    // Paused: no funding.
    let pauser = env.pauser.insecure_clone();
    let ix = env.ix_set_paused(&pauser.pubkey(), true);
    env.exec(&pauser, ix).unwrap();
    env.advance(DAY);
    let e2 = env.today() - 1;
    env.anchor_usage(e2, &[(A, 1)]);
    let ix = env.ix_fund_dev_vaults(&op.pubkey(), &source, e2, 1, vec![FundEntry { manifest_root: A, amount: 1 }]);
    expect_err(env.exec(&op, ix), "Paused");
}
