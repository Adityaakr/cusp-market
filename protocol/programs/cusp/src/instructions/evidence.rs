//! Evidence roots and scores. The operator anchors an hourly root over receipt leaves and a daily root over per-model
//! usage; an attestor anchors a daily root over score leaves. Anchors are immutable. Anyone can then copy one score
//! leaf into that provider's stats account with a Merkle proof, so only the root needs trust in the attestor.

use anchor_lang::prelude::*;

use crate::{
    error::CuspError,
    events::{EpochAnchored, ScorePosted},
    instructions::shared::{check_optional_string, check_string},
    merkle::{self, ScoreLeaf},
    state::*,
};

#[derive(Accounts)]
#[instruction(kind: AnchorKind, epoch: u64)]
pub struct AnchorEpoch<'info> {
    #[account(mut)]
    pub poster: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = poster, space = 8 + EpochAnchor::INIT_SPACE, seeds = [EpochAnchor::SEED, &[kind.seed()], &epoch.to_le_bytes()], bump)]
    pub anchor: Box<Account<'info, EpochAnchor>>,
    pub system_program: Program<'info, System>,
}

/// Receipts and usage roots: the operator. Score roots: an attestor. Only for an epoch that has ended (unix hour for
/// receipts, unix day otherwise), and once per (kind, epoch).
pub fn handle_anchor_epoch(ctx: Context<AnchorEpoch>, kind: AnchorKind, epoch: u64, root: [u8; 32], leaves_hash: [u8; 32], uri: String, count: u32) -> Result<()> {
    let c = &ctx.accounts.config;
    let who = ctx.accounts.poster.key();
    match kind {
        AnchorKind::Receipts | AnchorKind::Usage => require!(c.is_operator(&who), CuspError::NotOperator),
        AnchorKind::Score => require!(c.is_attestor(&who), CuspError::NotAttestor),
    }
    if count > 0 {
        check_string(&uri, MAX_URI)?;
    } else {
        check_optional_string(&uri, MAX_URI)?;
    }
    let now = Clock::get()?.unix_timestamp;
    let span = kind.epoch_secs() as u64;
    let end = epoch.checked_add(1).and_then(|e| e.checked_mul(span)).ok_or(CuspError::Overflow)?;
    require!(end <= now.max(0) as u64, CuspError::EpochNotOver);
    let a = &mut ctx.accounts.anchor;
    a.kind = kind;
    a.epoch = epoch;
    a.root = root;
    a.leaves_hash = leaves_hash;
    a.uri = uri;
    a.count = count;
    a.posted_at = now;
    a.challenge_until = now.checked_add(c.claim_window_secs).ok_or(CuspError::Overflow)?;
    a.poster = who;
    a.bump = ctx.bumps.anchor;
    emit!(EpochAnchored { kind, epoch, root, count, poster: who });
    Ok(())
}

#[derive(Accounts)]
#[instruction(epoch: u64, leaf: ScoreLeaf)]
pub struct PostScore<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [EpochAnchor::SEED, &[AnchorKind::Score.seed()], &epoch.to_le_bytes()], bump = anchor.bump)]
    pub anchor: Box<Account<'info, EpochAnchor>>,
    #[account(init_if_needed, payer = payer, space = 8 + ProviderModelStats::INIT_SPACE, seeds = [ProviderModelStats::SEED, leaf.provider.as_ref(), leaf.manifest_root.as_ref()], bump)]
    pub stats: Box<Account<'info, ProviderModelStats>>,
    pub system_program: Program<'info, System>,
}

/// Permissionless. Checks `leaf` against the epoch's score root and writes it, if it is newer than what is stored.
pub fn handle_post_score(ctx: Context<PostScore>, epoch: u64, leaf: ScoreLeaf, proof: Vec<[u8; 32]>) -> Result<()> {
    require!(ctx.accounts.anchor.kind == AnchorKind::Score, CuspError::WrongAnchorKind);
    require!(proof.len() <= MAX_PROOF, CuspError::ProofTooLong);
    for v in [leaf.score_bps, leaf.r_bps, leaf.v_bps, leaf.l_bps, leaf.t_bps] {
        require!(v <= BPS, CuspError::InvalidScore);
    }
    require!(merkle::verify(&ctx.accounts.anchor.root, &leaf.bytes(epoch), &proof), CuspError::InvalidProof);
    let s = &mut ctx.accounts.stats;
    require!(s.updates == 0 || epoch > s.epoch, CuspError::StaleScore);
    if s.updates == 0 {
        s.provider = leaf.provider;
        s.manifest_root = leaf.manifest_root;
        s.bump = ctx.bumps.stats;
    }
    s.score_bps = leaf.score_bps;
    s.r_bps = leaf.r_bps;
    s.v_bps = leaf.v_bps;
    s.l_bps = leaf.l_bps;
    s.t_bps = leaf.t_bps;
    s.n_effective = leaf.n_effective;
    s.epoch = epoch;
    // A zero score means the fault gate was closed (an upheld fault in the last 30 days).
    if leaf.score_bps == 0 {
        s.last_fault_epoch = epoch;
    }
    s.updates = s.updates.saturating_add(1);
    emit!(ScorePosted { provider: leaf.provider, manifest_root: leaf.manifest_root, epoch, score_bps: leaf.score_bps });
    Ok(())
}
