//! Governance: one config account created by the program's upgrade authority, a two-step admin handover, an
//! emergency pause and treasury withdrawals that can only reach the configured fee recipient.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{AdminAccepted, AdminProposed, ConfigUpdated, PauseSet, TreasuryWithdrawn},
    instructions::shared::{check_usdc_mint, pay_from_pda},
    state::*,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ConfigParams {
    pub guardian: Pubkey,
    pub attestor: Pubkey,
    pub fee_recipient: Pubkey,
    pub primary_fee_bps: u16,
    pub resale_fee_bps: u16,
    pub advance_bps: u16,
    pub bond_bps: u16,
    pub penalty_bps: u16,
    pub max_dev_share_bps: u16,
    pub min_provider_bond: u64,
    pub min_bid_deposit: u64,
    pub channel_dispute_secs: i64,
    pub settle_grace_secs: i64,
    pub clear_grace_secs: i64,
}

impl ConfigParams {
    fn validate(&self) -> Result<()> {
        let b = BPS as u16;
        require!(self.advance_bps <= b && self.bond_bps <= b && self.penalty_bps <= b && self.max_dev_share_bps <= b, CuspError::InvalidBps);
        require!(self.primary_fee_bps <= MAX_FEE_BPS && self.resale_fee_bps <= MAX_FEE_BPS, CuspError::FeeTooHigh);
        require!(self.advance_bps >= self.primary_fee_bps, CuspError::AdvanceBelowFee);
        for d in [self.channel_dispute_secs, self.settle_grace_secs, self.clear_grace_secs] {
            require!((0..=MAX_DURATION_SECS).contains(&d), CuspError::InvalidDuration);
        }
        Ok(())
    }

    fn apply(&self, c: &mut Config) {
        c.guardian = self.guardian;
        c.attestor = self.attestor;
        c.fee_recipient = self.fee_recipient;
        c.primary_fee_bps = self.primary_fee_bps;
        c.resale_fee_bps = self.resale_fee_bps;
        c.advance_bps = self.advance_bps;
        c.bond_bps = self.bond_bps;
        c.penalty_bps = self.penalty_bps;
        c.max_dev_share_bps = self.max_dev_share_bps;
        c.min_provider_bond = self.min_provider_bond;
        c.min_bid_deposit = self.min_bid_deposit;
        c.channel_dispute_secs = self.channel_dispute_secs;
        c.settle_grace_secs = self.settle_grace_secs;
        c.clear_grace_secs = self.clear_grace_secs;
    }
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    /// The program's upgrade authority, so nobody can initialize a freshly deployed program before its owner.
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ CuspError::WrongAccount)]
    pub program: Program<'info, crate::program::Cusp>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ CuspError::NotUpgradeAuthority)]
    pub program_data: Box<Account<'info, ProgramData>>,
    #[account(init, payer = authority, space = 8 + Config::INIT_SPACE, seeds = [Config::SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = authority, seeds = [Config::TREASURY_SEED], bump, token::mint = usdc_mint, token::authority = config, token::token_program = token_program)]
    pub treasury: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// `admin` may differ from the signer: deploy with a hot key, hand governance to a multisig in the same step.
pub fn handle_init_config(ctx: Context<InitConfig>, admin: Pubkey, params: ConfigParams) -> Result<()> {
    params.validate()?;
    check_usdc_mint(&ctx.accounts.usdc_mint.key(), ctx.accounts.usdc_mint.decimals)?;
    let c = &mut ctx.accounts.config;
    c.admin = admin;
    c.usdc_mint = ctx.accounts.usdc_mint.key();
    c.treasury = ctx.accounts.treasury.key();
    params.apply(c);
    c.bump = ctx.bumps.config;
    c.treasury_bump = ctx.bumps.treasury;
    emit!(ConfigUpdated { admin });
    Ok(())
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = admin @ CuspError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
}

/// New parameters apply to blocks listed from now on; live blocks keep the parameters they were listed under.
pub fn handle_update_config(ctx: Context<AdminOnly>, params: ConfigParams) -> Result<()> {
    params.validate()?;
    params.apply(&mut ctx.accounts.config);
    emit!(ConfigUpdated { admin: ctx.accounts.config.admin });
    Ok(())
}

/// Step one of an admin handover. Proposing `Pubkey::default()` cancels a pending handover.
pub fn handle_propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
    let c = &mut ctx.accounts.config;
    c.pending_admin = new_admin;
    emit!(AdminProposed { admin: c.admin, pending_admin: new_admin });
    Ok(())
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub pending_admin: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = pending_admin @ CuspError::NotPendingAdmin)]
    pub config: Box<Account<'info, Config>>,
}

/// Step two: the proposed key signs, so governance can never be handed to a mistyped or unusable address.
pub fn handle_accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
    let c = &mut ctx.accounts.config;
    require!(c.pending_admin != Pubkey::default(), CuspError::NotPendingAdmin);
    let previous = c.admin;
    c.admin = c.pending_admin;
    c.pending_admin = Pubkey::default();
    emit!(AdminAccepted { previous, admin: c.admin });
    Ok(())
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    pub signer: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
}

/// The guardian or the admin can pause; only the admin can unpause.
pub fn handle_set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
    let c = &mut ctx.accounts.config;
    let who = ctx.accounts.signer.key();
    if paused {
        require!(who == c.admin || who == c.guardian, CuspError::NotAdmin);
    } else {
        require!(who == c.admin, CuspError::NotAdmin);
    }
    c.paused = paused;
    emit!(PauseSet { by: who, paused });
    Ok(())
}

#[derive(Accounts)]
pub struct WithdrawTreasury<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = admin @ CuspError::NotAdmin, has_one = treasury @ CuspError::WrongAccount, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub treasury: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, constraint = destination.owner == config.fee_recipient @ CuspError::WrongAccount)]
    pub destination: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Protocol fees go to the configured fee recipient only, and never the part owed to model developers.
pub fn handle_withdraw_treasury(ctx: Context<WithdrawTreasury>, amount: u64) -> Result<()> {
    require!(amount > 0, CuspError::ZeroAmount);
    let free = ctx.accounts.treasury.amount.saturating_sub(ctx.accounts.config.dev_owed);
    require!(amount <= free, CuspError::TreasuryReserved);
    let bump = [ctx.accounts.config.bump];
    let seeds: &[&[u8]] = &[Config::SEED, &bump];
    pay_from_pda(
        &ctx.accounts.token_program,
        ctx.accounts.treasury.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.destination.to_account_info(),
        ctx.accounts.config.to_account_info(),
        &[seeds],
        amount,
    )?;
    emit!(TreasuryWithdrawn { destination: ctx.accounts.destination.key(), amount });
    Ok(())
}
