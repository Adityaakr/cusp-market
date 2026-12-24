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
    events::{AdminAccepted, AdminProposed, ConfigUpdated, PauseSet, Role, RoleSet, StakeMintSet, UsdcMintSet},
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

#[derive(Accounts)]
pub struct InitConfig<'info> {
    /// The program's upgrade authority, so nobody can initialize a freshly deployed program before its owner.
    #[account(mut)]
    pub authority: Signer<'info>,
    /// This program's ProgramData account (upgradeable loader), read by hand in `upgrade_authority`.
    /// CHECK: address and owner are checked against the loader's derivation.
    pub program_data: UncheckedAccount<'info>,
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

/// The upgrade authority recorded in this program's ProgramData account. The layout is the loader's bincode
/// encoding: `u32` tag (3 = ProgramData), `u64` slot, `Option<Pubkey>` (one tag byte, then 32 bytes). Parsed by hand
/// so the program carries no bincode or serde code.
fn upgrade_authority(program_data: &AccountInfo) -> Result<Option<Pubkey>> {
    let loader = solana_sdk_ids::bpf_loader_upgradeable::ID;
    let (expected, _) = Pubkey::find_program_address(&[crate::ID.as_ref()], &loader);
    require!(program_data.key() == expected && *program_data.owner == loader, CuspError::WrongAccount);
    let d = program_data.try_borrow_data()?;
    require!(d.len() >= 45 && d[..4] == 3u32.to_le_bytes(), CuspError::WrongAccount);
    Ok(match d[12] {
        1 => Some(Pubkey::new_from_array(d[13..45].try_into().unwrap())),
        _ => None,
    })
}

/// `admin` may differ from the signer: deploy with a hot key, hand governance to a multisig in the same step.
pub fn handle_init_config(ctx: Context<InitConfig>, admin: Pubkey, roles: Roles, params: ConfigParams) -> Result<()> {
    require!(upgrade_authority(&ctx.accounts.program_data)? == Some(ctx.accounts.authority.key()), CuspError::NotUpgradeAuthority);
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
    emit!(ConfigUpdated { admin });
    Ok(())
}

#[derive(Accounts)]
pub struct SetUsdcMint<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = admin @ CuspError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [OpenWeightsPool::SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, OpenWeightsPool>>,
    /// The pool's vault for the new mint, at `["pool_usdc", mint]` (the first mint's vault is `["pool_usdc"]`).
    #[account(init_if_needed, payer = admin, seeds = [OpenWeightsPool::VAULT_SEED, usdc_mint.key().as_ref()], bump, token::mint = usdc_mint, token::authority = pool, token::token_program = token_program)]
    pub pool_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Switches the settlement mint, for a deployment initialized with the wrong one (a devnet test mint, say). Allowed
/// only while the program holds nothing in the old mint: no provider stake, no model vault, no pool money.
pub fn handle_set_usdc_mint(ctx: Context<SetUsdcMint>) -> Result<()> {
    let c = &mut ctx.accounts.config;
    let pool = &mut ctx.accounts.pool;
    require!(c.providers == 0 && c.models == 0 && pool.received == 0 && pool.paid == 0, CuspError::MintInUse);
    check_usdc_mint(&ctx.accounts.usdc_mint.key(), ctx.accounts.usdc_mint.decimals)?;
    c.usdc_mint = ctx.accounts.usdc_mint.key();
    pool.vault = ctx.accounts.pool_vault.key();
    pool.vault_bump = ctx.bumps.pool_vault;
    emit!(UsdcMintSet { mint: c.usdc_mint, pool_vault: pool.vault, by: ctx.accounts.admin.key() });
    Ok(())
}

#[derive(Accounts)]
pub struct AllowStakeMint<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = admin @ CuspError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    pub mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, space = 8 + StakeMint::INIT_SPACE, seeds = [StakeMint::SEED, mint.key().as_ref()], bump)]
    pub stake_mint: Box<Account<'info, StakeMint>>,
    pub system_program: Program<'info, System>,
}

/// Lets providers stake in `mint` too (6 decimals; on mainnet only USDC). Providers already staked keep their mint.
pub fn handle_allow_stake_mint(ctx: Context<AllowStakeMint>) -> Result<()> {
    check_usdc_mint(&ctx.accounts.mint.key(), ctx.accounts.mint.decimals)?;
    let m = &mut ctx.accounts.stake_mint;
    m.mint = ctx.accounts.mint.key();
    m.added_at = Clock::get()?.unix_timestamp;
    m.bump = ctx.bumps.stake_mint;
    emit!(StakeMintSet { mint: m.mint, allowed: true, by: ctx.accounts.admin.key() });
    Ok(())
}

#[derive(Accounts)]
pub struct DisallowStakeMint<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = admin @ CuspError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, close = admin, seeds = [StakeMint::SEED, stake_mint.mint.as_ref()], bump = stake_mint.bump)]
    pub stake_mint: Box<Account<'info, StakeMint>>,
}

/// No new provider may register with that mint. Providers staked in it keep staking, unbonding and withdrawing.
pub fn handle_disallow_stake_mint(ctx: Context<DisallowStakeMint>) -> Result<()> {
    emit!(StakeMintSet { mint: ctx.accounts.stake_mint.mint, allowed: false, by: ctx.accounts.admin.key() });
    Ok(())
}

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
    emit!(ConfigUpdated { admin: ctx.accounts.config.admin });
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
    emit!(RoleSet { role, slot, key, by: c.admin });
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
    emit!(PauseSet { by: who, paused });
    Ok(())
}
