mod common;

use {
    common::*,
    cusp::{events::*, merkle::{self, ScoreLeaf}, state::*},
    solana_keypair::Keypair,
    solana_signer::Signer,
};

fn leaf(provider: &Keypair, root: [u8; 32], score: u16) -> ScoreLeaf {
    ScoreLeaf { provider: provider.pubkey(), manifest_root: root, score_bps: score, r_bps: 9_663, v_bps: 9_288, l_bps: 10_000, t_bps: 10_000, n_effective: 9_546 }
}

#[test]
fn anchors_need_the_right_role_an_ended_epoch_and_are_immutable() {
    let mut env = Env::new();
    let op = env.operator.insecure_clone();
    let att = env.attestor.insecure_clone();
    let day = env.today();
    let hour = (env.now() / HOUR) as u64;

    let ix = env.ix_anchor_epoch(&att.pubkey(), AnchorKind::Receipts, hour - 1, [1; 32], 10);
    expect_err(env.exec(&att, ix), "NotOperator");
    let ix = env.ix_anchor_epoch(&op.pubkey(), AnchorKind::Score, day - 1, [1; 32], 10);
    expect_err(env.exec(&op, ix), "NotAttestor");

    // The current hour and day have not ended.
    let ix = env.ix_anchor_epoch(&op.pubkey(), AnchorKind::Receipts, hour, [1; 32], 10);
    expect_err(env.exec(&op, ix), "EpochNotOver");
    let ix = env.ix_anchor_epoch(&att.pubkey(), AnchorKind::Score, day, [1; 32], 10);
    expect_err(env.exec(&att, ix), "EpochNotOver");

    let ix = env.ix_anchor_epoch(&op.pubkey(), AnchorKind::Receipts, hour - 1, [1; 32], 10);
    let meta = env.run_as(&op, ix).unwrap();
    let ev = events::<EpochAnchored>(&meta);
    assert_eq!((ev[0].kind, ev[0].epoch, ev[0].count), (AnchorKind::Receipts, hour - 1, 10));
    let a: EpochAnchor = env.load(&anchor_pda(AnchorKind::Receipts, hour - 1));
    assert_eq!((a.root, a.poster, a.challenge_until), ([1; 32], op.pubkey(), env.now() + CLAIM_WINDOW));

    // Once per (kind, epoch); the same epoch number of another kind is a different account.
    let ix = env.ix_anchor_epoch(&op.pubkey(), AnchorKind::Receipts, hour - 1, [9; 32], 10);
    assert!(env.exec(&op, ix).is_err());
    let ix = env.ix_anchor_epoch(&op.pubkey(), AnchorKind::Usage, day - 1, [1; 32], 3);
    env.exec(&op, ix).unwrap();
    let ix = env.ix_anchor_epoch(&att.pubkey(), AnchorKind::Score, day - 1, [1; 32], 3);
    env.exec(&att, ix).unwrap();
}

#[test]
fn post_score_writes_stats_for_a_valid_proof_and_refuses_forgeries() {
    let mut env = Env::new();
    let att = env.attestor.insecure_clone();
    let anyone = env.wallet(0);
    let (p1, p2, p3) = (Keypair::new(), Keypair::new(), Keypair::new());
    let m = [0xAB; 32];
    let day = env.today() - 1;
    let leaves = [leaf(&p1, m, 9_576), leaf(&p2, m, 1_153), leaf(&p3, [0xCD; 32], 0)];
    let bytes: Vec<Vec<u8>> = leaves.iter().map(|l| l.bytes(day)).collect();
    let root = merkle::root(&bytes);
    let ix = env.ix_anchor_epoch(&att.pubkey(), AnchorKind::Score, day, root, 3);
    env.exec(&att, ix).unwrap();

    // Anyone posts a leaf with its proof.
    let ix = env.ix_post_score(&anyone.pubkey(), day, leaves[0], merkle::proof(&bytes, &bytes[0]));
    let meta = env.run_as(&anyone, ix).unwrap();
    assert_eq!(events::<ScorePosted>(&meta)[0].score_bps, 9_576);
    let s: ProviderModelStats = env.load(&stats_pda(&p1.pubkey(), &m));
    assert_eq!((s.score_bps, s.r_bps, s.v_bps, s.n_effective, s.epoch, s.updates), (9_576, 9_663, 9_288, 9_546, day, 1));

    // A forged leaf (one basis point higher) fails under the honest proof.
    let mut forged = leaves[1];
    forged.score_bps += 1;
    let ix = env.ix_post_score(&anyone.pubkey(), day, forged, merkle::proof(&bytes, &bytes[1]));
    expect_err(env.exec(&anyone, ix), "InvalidProof");
    // The right leaf under a different epoch number fails too: the epoch is in the leaf.
    let ix = env.ix_post_score(&anyone.pubkey(), day, leaves[1], merkle::proof(&bytes, &bytes[0]));
    expect_err(env.exec(&anyone, ix), "InvalidProof");
    let ix = env.ix_post_score(&anyone.pubkey(), day, leaves[1], merkle::proof(&bytes, &bytes[1]));
    env.exec(&anyone, ix).unwrap();

    // A zero score records the fault epoch.
    let ix = env.ix_post_score(&anyone.pubkey(), day, leaves[2], merkle::proof(&bytes, &bytes[2]));
    env.exec(&anyone, ix).unwrap();
    assert_eq!(env.load::<ProviderModelStats>(&stats_pda(&p3.pubkey(), &[0xCD; 32])).last_fault_epoch, day);

    // Reposting the same epoch, or an older one, is refused; a newer epoch replaces it.
    let ix = env.ix_post_score(&anyone.pubkey(), day, leaves[0], merkle::proof(&bytes, &bytes[0]));
    expect_err(env.exec(&anyone, ix), "StaleScore");
    env.advance(DAY);
    let next = day + 1;
    let newer = leaf(&p1, m, 9_600);
    let nb = vec![newer.bytes(next)];
    let ix = env.ix_anchor_epoch(&att.pubkey(), AnchorKind::Score, next, merkle::root(&nb), 1);
    env.exec(&att, ix).unwrap();
    let ix = env.ix_post_score(&anyone.pubkey(), next, newer, vec![]);
    env.exec(&anyone, ix).unwrap();
    let s: ProviderModelStats = env.load(&stats_pda(&p1.pubkey(), &m));
    assert_eq!((s.score_bps, s.epoch, s.updates), (9_600, next, 2));

    // Components above 10000 bps are refused even with a valid root.
    let mut bad = leaf(&p2, [0xEE; 32], 10_001);
    bad.r_bps = 0;
    let bb = vec![bad.bytes(next - 2)];
    let ix = env.ix_anchor_epoch(&att.pubkey(), AnchorKind::Score, next - 2, merkle::root(&bb), 1);
    env.exec(&att, ix).unwrap();
    let ix = env.ix_post_score(&anyone.pubkey(), next - 2, bad, vec![]);
    expect_err(env.exec(&anyone, ix), "InvalidScore");
}
