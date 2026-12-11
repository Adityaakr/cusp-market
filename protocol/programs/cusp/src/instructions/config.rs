//! Governance: one config account created by the program's upgrade authority, a two-step admin handover, per-role
//! setters, an expiring emergency pause, an emergency freeze, and treasury withdrawals that can only reach the
//! configured fee recipient.
//!
//! Roles (ARC 6.2): the admin (a timelocked multisig) sets parameters and roles and can renew a pause; the guardian
//! can only start a pause, which lapses after `PAUSE_SECS`; the emergency role (a separate quorum, no timelock) can
//! freeze for up to `FREEZE_SECS` (exits included), unpause, unfreeze and remove the guardian or the attestor, and
//! nothing else. Halts stop block and channel clocks (see `Config::halted_secs`).

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{AdminAccepted, AdminProposed, ConfigUpdated, FreezeSet, PauseSet, Role, RoleSet, TreasuryWithdrawn},
    instructions::shared::{check_usdc_mint, pay_from_pda, require_not_frozen},
    math::check_default_economics,
    state::*,
};

/// The keys holding each role. Set once at initialization, then one at a time with `set_role`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct Roles {
    pub guardian: Pubkey,
    pub attestor: Pubkey,
    pub fee_recipient: Pubkey,
    pub emergency: Pubkey,
}

/// Economic and timing parameters. Changing them never touches roles, and never applies to live blocks.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ConfigParams {
    pub primary_fee_bps: u16,
    pub resale_fee_bps: u16,
    pub advance_bps: u16,
    pub bond_bps: u16,
    pub penalty_bps: u16,
    pub max_dev_share_bps: u16,
    pub bond_margin_bps: u16,
    pub min_tpm_coverage_bps: u16,
    pub default_availability_bps: u16,
    pub min_provider_bond: u64,
    pub min_bid_deposit: u64,
    pub channel_dispute_secs: i64,
    pub settle_grace_secs: i64,
    pub clear_grace_secs: i64,
    pub max_clock_stop_secs: i64,
    pub expiry_claim_secs: i64,
}

impl ConfigParams {
    fn validate(&self) -> Result<()> {
        let b = BPS as u16;
        require!(
            self.advance_bps <= b && self.bond_bps <= b && self.penalty_bps <= b && self.max_dev_share_bps <= b && self.bond_margin_bps <= b && self.default_availability_bps <= b,
            CuspError::InvalidBps
        );
        require!(self.primary_fee_bps <= MAX_FEE_BPS && self.resale_fee_bps <= MAX_FEE_BPS, CuspError::FeeTooHigh);
        require!(self.advance_bps >= self.primary_fee_bps, CuspError::AdvanceBelowFee);
        // P-17: delivering nothing never pays once the misses are recorded (see `check_default_economics`).
        check_default_economics(self.advance_bps, self.primary_fee_bps, self.bond_bps, self.penalty_bps, self.bond_margin_bps)?;
        for d in [self.channel_dispute_secs, self.settle_grace_secs, self.clear_grace_secs, self.max_clock_stop_secs, self.expiry_claim_secs] {
            require!((0..=MAX_DURATION_SECS).contains(&d), CuspError::InvalidDuration);
        }
        Ok(())
    }

    fn apply(&self, c: &mut Config) {
        c.primary_fee_bps = self.primary_fee_bps;
        c.resale_fee_bps = self.resale_fee_bps;
        c.advance_bps = self.advance_bps;
        c.bond_bps = self.bond_bps;
        c.penalty_bps = self.penalty_bps;
        c.max_dev_share_bps = self.max_dev_share_bps;
        c.bond_margin_bps = self.bond_margin_bps;
        c.min_tpm_coverage_bps = self.min_tpm_coverage_bps;
        c.default_availability_bps = self.default_availability_bps;
        c.min_provider_bond = self.min_provider_bond;
        c.min_bid_deposit = self.min_bid_deposit;
        c.channel_dispute_secs = self.channel_dispute_secs;
        c.settle_grace_secs = self.settle_grace_secs;
        c.clear_grace_secs = self.clear_grace_secs;
        c.max_clock_stop_secs = self.max_clock_stop_secs;
        c.expiry_claim_secs = self.expiry_claim_secs;
    }
}

#[event_cpi]
#[derive(Accounts)]
pub struct InitConfig<'info> {
    /// The program's upgrade authority, so nobody can initialize a freshly deployed program before its owner.
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(constraint = cusp_program.programdata_address()? == Some(program_data.key()) @ CuspError::WrongAccount)]
    pub cusp_program: Program<'info, crate::program::Cusp>,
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
pub fn handle_init_config(ctx: Context<InitConfig>, admin: Pubkey, roles: Roles, params: ConfigParams) -> Result<()> {
    params.validate()?;
    check_usdc_mint(&ctx.accounts.usdc_mint.key(), ctx.accounts.usdc_mint.decimals)?;
    let c = &mut ctx.accounts.config;
    c.admin = admin;
    c.guardian = roles.guardian;
    c.attestor = roles.attestor;
    c.fee_recipient = roles.fee_recipient;
    c.emergency = roles.emergency;
    c.usdc_mint = ctx.accounts.usdc_mint.key();
    c.treasury = ctx.accounts.treasury.key();
    params.apply(c);
    c.bump = ctx.bumps.config;
    c.treasury_bump = ctx.bumps.treasury;
    emit_cpi!(ConfigUpdated { admin });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = admin @ CuspError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
}

/// New parameters apply to blocks listed from now on; live blocks keep the parameters they were listed under.
/// Roles are not parameters: they change only through `set_role`.
pub fn handle_update_config(ctx: Context<AdminOnly>, params: ConfigParams) -> Result<()> {
    params.validate()?;
    params.apply(&mut ctx.accounts.config);
    emit_cpi!(ConfigUpdated { admin: ctx.accounts.config.admin });
    Ok(())
}

/// The admin sets one role at a time. Setting the default key removes the role.
pub fn handle_set_role(ctx: Context<AdminOnly>, role: Role, key: Pubkey) -> Result<()> {
    let c = &mut ctx.accounts.config;
    match role {
        Role::Guardian => c.guardian = key,
        Role::Attestor => c.attestor = key,
        Role::FeeRecipient => c.fee_recipient = key,
        Role::Emergency => c.emergency = key,
    }
    emit_cpi!(RoleSet { role, key, by: c.admin });
    Ok(())
}

/// Step one of an admin handover. Proposing `Pubkey::default()` cancels a pending handover.
pub fn handle_propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
    let c = &mut ctx.accounts.config;
    c.pending_admin = new_admin;
    emit_cpi!(AdminProposed { admin: c.admin, pending_admin: new_admin });
    Ok(())
}

#[event_cpi]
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
    emit_cpi!(AdminAccepted { previous, admin: c.admin });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct SetPaused<'info> {
    pub signer: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
}

/// Pausing: the guardian can start a pause when none is in force; the admin can start or renew one. Either way it
/// lapses `PAUSE_SECS` after the last start or renewal. Unpausing: the admin or the emergency role.
pub fn handle_set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let c = &mut ctx.accounts.config;
    let who = ctx.accounts.signer.key();
    let is_admin = who == c.admin;
    if paused {
        require!(is_admin || (who == c.guardian && c.guardian != Pubkey::default()), CuspError::NotGuardian);
        require!(is_admin || !c.is_paused(now), CuspError::PauseActive);
    } else {
        require!(is_admin || (who == c.emergency && c.emergency != Pubkey::default()), CuspError::NotAdmin);
    }
    c.close_halt(now);
    c.paused = paused;
    c.pause_expires_at = if paused { now + PAUSE_SECS } else { now };
    c.reopen_halt(now);
    emit_cpi!(PauseSet { by: who, paused, expires_at: c.pause_expires_at });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct EmergencyOnly<'info> {
    pub signer: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
}

fn require_emergency(c: &Config, who: &Pubkey) -> Result<()> {
    require!(*who == c.emergency && c.emergency != Pubkey::default(), CuspError::NotEmergency);
    Ok(())
}

/// Emergency freeze: halts everything, exits included, for `FREEZE_SECS`. It cannot be renewed while it runs.
pub fn handle_freeze(ctx: Context<EmergencyOnly>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let c = &mut ctx.accounts.config;
    let who = ctx.accounts.signer.key();
    require_emergency(c, &who)?;
    require!(!c.is_frozen(now), CuspError::FreezeActive);
    c.close_halt(now);
    c.frozen_until = now + FREEZE_SECS;
    c.reopen_halt(now);
    emit_cpi!(FreezeSet { by: who, frozen_until: c.frozen_until });
    Ok(())
}

/// Lifts a freeze early: the emergency role or the admin.
pub fn handle_unfreeze(ctx: Context<EmergencyOnly>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let c = &mut ctx.accounts.config;
    let who = ctx.accounts.signer.key();
    if who != c.admin {
        require_emergency(c, &who)?;
    }
    c.close_halt(now);
    c.frozen_until = c.frozen_until.min(now);
    c.reopen_halt(now);
    emit_cpi!(FreezeSet { by: who, frozen_until: c.frozen_until });
    Ok(())
}

/// The emergency role can remove the guardian or the attestor (never add or replace one).
pub fn handle_remove_role(ctx: Context<EmergencyOnly>, role: Role) -> Result<()> {
    let c = &mut ctx.accounts.config;
    let who = ctx.accounts.signer.key();
    require_emergency(c, &who)?;
    match role {
        Role::Guardian => c.guardian = Pubkey::default(),
        Role::Attestor => c.attestor = Pubkey::default(),
        _ => return err!(CuspError::NotAdmin),
    }
    emit_cpi!(RoleSet { role, key: Pubkey::default(), by: who });
    Ok(())
}

#[event_cpi]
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
    require_not_frozen(&ctx.accounts.config, Clock::get()?.unix_timestamp)?;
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
    emit_cpi!(TreasuryWithdrawn { destination: ctx.accounts.destination.key(), amount });
    Ok(())
}
