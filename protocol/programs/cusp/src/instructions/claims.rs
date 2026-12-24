//! Developer claims and the developer vault. A developer commits a signed `cusp.json` to the model's Hugging Face
//! repo; the claim verifier checks it and attests here; anyone may challenge during `claim_window_secs`; after the
//! window anyone finalizes, and the payout key withdraws. Accruals nobody claims for `unclaimed_sweep_secs` are swept
//! into the open-weights pool.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{ModelClaimChanged, RoyaltyWithdrawn, UnclaimedSwept},
    instructions::shared::{pay_from_pda, require_live},
    state::*,
};

fn claim_changed(m: &ModelEntry, by: Pubkey) -> ModelClaimChanged {
    ModelClaimChanged { manifest_root: m.manifest_root, state: m.claim.state, payout: m.claim.payout, royalty_bps: m.claim.royalty_bps, challenge_until: m.claim.challenge_until, by }
}

#[derive(Accounts)]
pub struct ClaimAction<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [ModelEntry::SEED, model.manifest_root.as_ref()], bump = model.bump)]
    pub model: Box<Account<'info, ModelEntry>>,
}

/// The claim verifier attests an unclaimed model's claim and opens the challenge window.
pub fn handle_attest_model_claim(ctx: Context<ClaimAction>, payout: Pubkey, royalty_bps: u16, evidence_hash: [u8; 32]) -> Result<()> {
    let c = &ctx.accounts.config;
    require_live(c)?;
    let who = ctx.accounts.signer.key();
    require!(c.is_claim_verifier(&who), CuspError::NotClaimVerifier);
    require!(royalty_bps <= c.max_royalty_bps, CuspError::RoyaltyTooHigh);
    require!(payout != Pubkey::default(), CuspError::WrongAccount);
    let now = Clock::get()?.unix_timestamp;
    let window = c.claim_window_secs;
    let m = &mut ctx.accounts.model;
    require!(m.claim.state == ClaimState::Unclaimed, CuspError::WrongClaimState);
    m.claim = ModelClaim { state: ClaimState::Pending, payout, royalty_bps, claimed_at: now, challenge_until: now.checked_add(window).ok_or(CuspError::Overflow)?, evidence_hash, ..ModelClaim::default() };
    emit!(claim_changed(m, who));
    Ok(())
}

/// Anyone may challenge a pending claim inside the window, publishing evidence off chain and its hash here.
pub fn handle_challenge_model_claim(ctx: Context<ClaimAction>, evidence_hash: [u8; 32]) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let who = ctx.accounts.signer.key();
    let m = &mut ctx.accounts.model;
    require!(m.claim.state == ClaimState::Pending, CuspError::WrongClaimState);
    require!(now < m.claim.challenge_until, CuspError::ChallengeWindowClosed);
    m.claim.state = ClaimState::Challenged;
    m.claim.challenger = who;
    m.claim.challenge_hash = evidence_hash;
    emit!(claim_changed(m, who));
    Ok(())
}

/// v1: the admin resolves a challenge. Upholding the claim makes it final; rejecting it clears the model back to
/// unclaimed, so a correct claim can be attested again.
pub fn handle_resolve_model_claim(ctx: Context<ClaimAction>, uphold_claim: bool) -> Result<()> {
    let who = ctx.accounts.signer.key();
    require!(who == ctx.accounts.config.admin, CuspError::NotAdmin);
    let m = &mut ctx.accounts.model;
    require!(m.claim.state == ClaimState::Challenged, CuspError::WrongClaimState);
    if uphold_claim {
        m.claim.state = ClaimState::Claimed;
    } else {
        m.claim = ModelClaim::default();
    }
    emit!(claim_changed(m, who));
    Ok(())
}

/// Permissionless once the window has passed without a challenge.
pub fn handle_finalize_model_claim(ctx: Context<ClaimAction>) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    let now = Clock::get()?.unix_timestamp;
    let m = &mut ctx.accounts.model;
    require!(m.claim.state == ClaimState::Pending, CuspError::WrongClaimState);
    require!(now >= m.claim.challenge_until, CuspError::ChallengeWindowOpen);
    m.claim.state = ClaimState::Claimed;
    emit!(claim_changed(m, ctx.accounts.signer.key()));
    Ok(())
}

/// The claimed payout key sets its opt-in royalty, 0 up to `max_royalty_bps`, shown on endpoint prices.
pub fn handle_set_royalty(ctx: Context<ClaimAction>, royalty_bps: u16) -> Result<()> {
    let c = &ctx.accounts.config;
    require_live(c)?;
    require!(royalty_bps <= c.max_royalty_bps, CuspError::RoyaltyTooHigh);
    let who = ctx.accounts.signer.key();
    let m = &mut ctx.accounts.model;
    require!(m.claim.state == ClaimState::Claimed, CuspError::WrongClaimState);
    require!(who == m.claim.payout, CuspError::NotPayout);
    m.claim.royalty_bps = royalty_bps;
    emit!(claim_changed(m, who));
    Ok(())
}

#[derive(Accounts)]
pub struct VaultAction<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::InvalidMint)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [ModelEntry::SEED, model.manifest_root.as_ref()], bump = model.bump)]
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(mut, seeds = [DevVault::SEED, model.manifest_root.as_ref()], bump = dev_vault.bump, has_one = vault @ CuspError::WrongAccount)]
    pub dev_vault: Box<Account<'info, DevVault>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    /// Withdrawals: any USDC account the payout chooses. Sweeps: the pool vault.
    #[account(mut, token::mint = usdc_mint)]
    pub destination: Box<Account<'info, TokenAccount>>,
    /// Sweeps credit the pool's books.
    #[account(mut, seeds = [OpenWeightsPool::SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, OpenWeightsPool>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
}

fn vault_seeds<'a>(root: &'a [u8; 32], bump: &'a [u8; 1]) -> [&'a [u8]; 3] {
    [DevVault::SEED, root.as_ref(), bump.as_ref()]
}

/// The claimed payout key withdraws up to the vault's balance, to any USDC account.
pub fn handle_withdraw_royalty(ctx: Context<VaultAction>, amount: u64) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    require!(amount > 0, CuspError::ZeroAmount);
    let m = &ctx.accounts.model;
    require!(m.claim.state == ClaimState::Claimed, CuspError::WrongClaimState);
    require!(ctx.accounts.signer.key() == m.claim.payout, CuspError::NotPayout);
    require!(amount <= ctx.accounts.dev_vault.balance(), CuspError::InsufficientVault);
    let root = m.manifest_root;
    let bump = [ctx.accounts.dev_vault.bump];
    let seeds = vault_seeds(&root, &bump);
    pay_from_pda(
        &ctx.accounts.token_program,
        ctx.accounts.vault.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.destination.to_account_info(),
        ctx.accounts.dev_vault.to_account_info(),
        &[&seeds],
        amount,
    )?;
    let v = &mut ctx.accounts.dev_vault;
    v.withdrawn = v.withdrawn.checked_add(amount).ok_or(CuspError::Overflow)?;
    emit!(RoyaltyWithdrawn { manifest_root: root, payout: m.claim.payout, destination: ctx.accounts.destination.key(), amount });
    Ok(())
}

/// Permissionless: moves accruals at least `unclaimed_sweep_secs` old from an unclaimed model's vault into the
/// open-weights pool. A pending or challenged claim stops the sweep.
pub fn handle_sweep_unclaimed(ctx: Context<VaultAction>) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    require!(ctx.accounts.model.claim.state == ClaimState::Unclaimed, CuspError::WrongClaimState);
    require!(ctx.accounts.destination.key() == ctx.accounts.pool.vault, CuspError::WrongAccount);
    let now = Clock::get()?.unix_timestamp;
    let v = &mut ctx.accounts.dev_vault;
    v.age(now);
    let amount = v.aged.min(v.balance());
    require!(amount > 0, CuspError::NothingToSweep);
    v.aged = 0;
    v.swept = v.swept.checked_add(amount).ok_or(CuspError::Overflow)?;
    let root = v.manifest_root;
    let bump = [v.bump];
    let seeds = vault_seeds(&root, &bump);
    pay_from_pda(
        &ctx.accounts.token_program,
        ctx.accounts.vault.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.destination.to_account_info(),
        ctx.accounts.dev_vault.to_account_info(),
        &[&seeds],
        amount,
    )?;
    let pool = &mut ctx.accounts.pool;
    pool.received = pool.received.checked_add(amount).ok_or(CuspError::Overflow)?;
    emit!(UnclaimedSwept { manifest_root: root, amount });
    Ok(())
}
