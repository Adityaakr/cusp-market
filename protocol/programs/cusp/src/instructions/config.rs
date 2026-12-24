//! Governance: one config account created by the program's upgrade authority (which also creates the open-weights
//! pool), a two-step admin handover, per-role setters and a pause.
//!
//! Roles: the admin sets parameters and roles, unpauses and resolves claim challenges; the operator (CUSP's gateway)
//! anchors receipt and usage roots and funds developer vaults; up to three attestors (the verifier) anchor score roots
//! and set provider status; the claim verifier attests developer claims; the pauser can only pause.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{AdminAccepted, AdminProposed, ConfigUpdated, PauseSet, Role, RoleSet},
    instructions::shared::check_usdc_mint,
    state::*,
};

/// The keys holding each role. Set at initialization, then one at a time with `set_role`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct Roles {
    pub operator: Pubkey,
    pub attestors: [Pubkey; ATTESTORS],
    pub claim_verifier: Pubkey,
    pub pauser: Pubkey,
}

/// Economic and timing parameters. Changing them never touches roles.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ConfigParams {
    pub fee_bps: u16,
    pub dev_share_bps: u16,
    pub max_royalty_bps: u16,
    pub min_stake: u64,
    pub unbonding_secs: i64,
    pub claim_window_secs: i64,
    pub unclaimed_sweep_secs: i64,
}

impl ConfigParams {
    fn validate(&self) -> Result<()> {
        require!(self.fee_bps <= MAX_FEE_BPS && self.dev_share_bps <= MAX_FEE_BPS, CuspError::FeeTooHigh);
        require!(self.max_royalty_bps <= MAX_ROYALTY_CAP_BPS, CuspError::FeeTooHigh);
        require!(self.min_stake > 0, CuspError::ZeroAmount);
        for d in [self.unbonding_secs, self.claim_window_secs] {
            require!((0..=MAX_DURATION_SECS).contains(&d), CuspError::InvalidDuration);
        }
        // The sweep window sets the developer vaults' ring buckets, so it must be at least one bucket per period.
        require!((RING_PERIODS..=MAX_DURATION_SECS).contains(&self.unclaimed_sweep_secs), CuspError::InvalidDuration);
        Ok(())
    }

    fn apply(&self, c: &mut Config) {
        c.fee_bps = self.fee_bps;
        c.dev_share_bps = self.dev_share_bps;
        c.max_royalty_bps = self.max_royalty_bps;
        c.min_stake = self.min_stake;
        c.unbonding_secs = self.unbonding_secs;
        c.claim_window_secs = self.claim_window_secs;
        c.unclaimed_sweep_secs = self.unclaimed_sweep_secs;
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
    #[account(init, payer = authority, space = 8 + OpenWeightsPool::INIT_SPACE, seeds = [OpenWeightsPool::SEED], bump)]
    pub pool: Box<Account<'info, OpenWeightsPool>>,
    #[account(init, payer = authority, seeds = [OpenWeightsPool::VAULT_SEED], bump, token::mint = usdc_mint, token::authority = pool, token::token_program = token_program)]
    pub pool_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// `admin` may differ from the signer: deploy with a hot key, hand governance to a multisig in the same step.
pub fn handle_init_config(ctx: Context<InitConfig>, admin: Pubkey, roles: Roles, params: ConfigParams) -> Result<()> {
    params.validate()?;
    check_usdc_mint(&ctx.accounts.usdc_mint.key(), ctx.accounts.usdc_mint.decimals)?;
    let c = &mut ctx.accounts.config;
    c.admin = admin;
    c.operator = roles.operator;
    c.attestors = roles.attestors;
    c.claim_verifier = roles.claim_verifier;
    c.pauser = roles.pauser;
    c.usdc_mint = ctx.accounts.usdc_mint.key();
    params.apply(c);
    c.bump = ctx.bumps.config;
    let pool = &mut ctx.accounts.pool;
    pool.vault = ctx.accounts.pool_vault.key();
    pool.bump = ctx.bumps.pool;
    pool.vault_bump = ctx.bumps.pool_vault;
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

/// New parameters apply from now on. Existing developer vaults keep their ring bucket length.
pub fn handle_update_config(ctx: Context<AdminOnly>, params: ConfigParams) -> Result<()> {
    params.validate()?;
    params.apply(&mut ctx.accounts.config);
    emit_cpi!(ConfigUpdated { admin: ctx.accounts.config.admin });
    Ok(())
}

/// The admin sets one role at a time; `slot` picks the attestor slot (0..3) and must be 0 otherwise. Setting the
/// default key removes the role.
pub fn handle_set_role(ctx: Context<AdminOnly>, role: Role, slot: u8, key: Pubkey) -> Result<()> {
    let c = &mut ctx.accounts.config;
    match role {
        Role::Attestor => {
            require!((slot as usize) < ATTESTORS, CuspError::InvalidRoleSlot);
            c.attestors[slot as usize] = key;
        }
        _ => {
            require!(slot == 0, CuspError::InvalidRoleSlot);
            match role {
                Role::Operator => c.operator = key,
                Role::ClaimVerifier => c.claim_verifier = key,
                Role::Pauser => c.pauser = key,
                Role::Attestor => unreachable!(),
            }
        }
    }
    emit_cpi!(RoleSet { role, slot, key, by: c.admin });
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

/// The admin or the pauser pauses; only the admin unpauses.
pub fn handle_set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
    let c = &mut ctx.accounts.config;
    let who = ctx.accounts.signer.key();
    let is_admin = who == c.admin;
    if paused {
        require!(is_admin || (who == c.pauser && c.pauser != Pubkey::default()), CuspError::NotPauser);
    } else {
        require!(is_admin, CuspError::NotAdmin);
    }
    c.paused = paused;
    emit_cpi!(PauseSet { by: who, paused });
    Ok(())
}
