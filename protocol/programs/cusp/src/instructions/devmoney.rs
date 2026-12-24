//! Moving the developer share into developer vaults. Once a day the operator transfers `dev_share_bps` plus any
//! royalties of that day's settled usage from CUSP's vault into each model's `DevVault`, against the day's anchored
//! usage root, so anyone can check each amount against a usage leaf. The same path pays claimed developers out of
//! the open-weights pool.
//!
//! Accounts after the fixed ones come in pairs, one pair per entry, in entry order: the model's `DevVault` PDA and
//! its USDC vault. `distribute_pool` adds the model's `ModelEntry` to each entry (three accounts per entry).

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::DevVaultsFunded,
    instructions::shared::{pay_from_pda, pay_from_user, require_live},
    state::*,
};

/// Most entries in one transaction (the account list is the real limit; a lookup table helps).
pub const MAX_FUND_ENTRIES: usize = 16;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct FundEntry {
    pub manifest_root: [u8; 32],
    pub amount: u64,
}

#[derive(Accounts)]
#[instruction(epoch: u64)]
pub struct FundDevVaults<'info> {
    pub operator: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::InvalidMint)]
    pub config: Box<Account<'info, Config>>,
    /// The day's usage root; the amounts must be checkable against its leaves.
    #[account(mut, seeds = [EpochAnchor::SEED, &[AnchorKind::Usage.seed()], &epoch.to_le_bytes()], bump = anchor.bump)]
    pub anchor: Box<Account<'info, EpochAnchor>>,
    /// CUSP's settlement vault (a USDC account the operator controls).
    #[account(mut, token::mint = usdc_mint, token::authority = operator)]
    pub source: Box<Account<'info, TokenAccount>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
}

fn check_entries(entries: &[FundEntry], total: u64) -> Result<()> {
    require!(!entries.is_empty() && entries.len() <= MAX_FUND_ENTRIES, CuspError::TooManyEntries);
    let mut sum: u64 = 0;
    for e in entries {
        require!(e.amount > 0, CuspError::ZeroAmount);
        sum = sum.checked_add(e.amount).ok_or(CuspError::Overflow)?;
    }
    require!(sum == total, CuspError::TotalMismatch);
    Ok(())
}

/// Loads entry `i`'s vault accounts, checks them against its manifest root, and records the accrual. Each epoch funds
/// a vault at most once.
fn credit<'info>(dev_vault_info: &'info AccountInfo<'info>, vault_info: &AccountInfo<'info>, e: &FundEntry, epoch: u64, now: i64, from_pool: bool) -> Result<Account<'info, DevVault>> {
    let (expected, _) = Pubkey::find_program_address(&[DevVault::SEED, &e.manifest_root], &crate::ID);
    require!(dev_vault_info.key() == expected, CuspError::EntryAccountsMismatch);
    require!(dev_vault_info.is_writable && vault_info.is_writable, CuspError::EntryAccountsMismatch);
    let mut v: Account<'info, DevVault> = Account::try_from(dev_vault_info)?;
    require!(v.vault == vault_info.key(), CuspError::EntryAccountsMismatch);
    let last = if from_pool { &mut v.last_pool_epoch } else { &mut v.last_funded_epoch };
    require!(*last < epoch, CuspError::AlreadyFunded);
    *last = epoch;
    v.accrue(now, e.amount).ok_or(CuspError::Overflow)?;
    Ok(v)
}

pub fn handle_fund_dev_vaults<'info>(ctx: Context<'info, FundDevVaults<'info>>, epoch: u64, total: u64, entries: Vec<FundEntry>) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    require!(ctx.accounts.config.is_operator(&ctx.accounts.operator.key()), CuspError::NotOperator);
    check_entries(&entries, total)?;
    require!(ctx.remaining_accounts.len() == 2 * entries.len(), CuspError::EntryAccountsMismatch);
    let now = Clock::get()?.unix_timestamp;
    for (i, e) in entries.iter().enumerate() {
        let dv = &ctx.remaining_accounts[2 * i];
        let vault = &ctx.remaining_accounts[2 * i + 1];
        let v = credit(dv, vault, e, epoch, now, false)?;
        pay_from_user(
            &ctx.accounts.token_program,
            ctx.accounts.source.to_account_info(),
            ctx.accounts.usdc_mint.to_account_info(),
            ctx.accounts.usdc_mint.decimals,
            vault.clone(),
            ctx.accounts.operator.to_account_info(),
            e.amount,
        )?;
        v.exit(&crate::ID)?;
    }
    let a = &mut ctx.accounts.anchor;
    a.funded = a.funded.checked_add(total).ok_or(CuspError::Overflow)?;
    emit!(DevVaultsFunded { epoch, total, entries: entries.len() as u32, from_pool: false });
    Ok(())
}

#[derive(Accounts)]
#[instruction(epoch: u64)]
pub struct DistributePool<'info> {
    pub operator: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::InvalidMint)]
    pub config: Box<Account<'info, Config>>,
    /// The usage root the shares were computed from.
    #[account(seeds = [EpochAnchor::SEED, &[AnchorKind::Usage.seed()], &epoch.to_le_bytes()], bump = anchor.bump)]
    pub anchor: Box<Account<'info, EpochAnchor>>,
    #[account(mut, seeds = [OpenWeightsPool::SEED], bump = pool.bump, has_one = vault @ CuspError::WrongAccount)]
    pub pool: Box<Account<'info, OpenWeightsPool>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
}

/// The operator pays claimed developers out of the open-weights pool, in proportion to independent-buyer usage in
/// the epoch's usage root. Unclaimed models get nothing from the pool.
pub fn handle_distribute_pool<'info>(ctx: Context<'info, DistributePool<'info>>, epoch: u64, total: u64, entries: Vec<FundEntry>) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    require!(ctx.accounts.config.is_operator(&ctx.accounts.operator.key()), CuspError::NotOperator);
    check_entries(&entries, total)?;
    require!(ctx.remaining_accounts.len() == 3 * entries.len(), CuspError::EntryAccountsMismatch);
    let now = Clock::get()?.unix_timestamp;
    let bump = [ctx.accounts.pool.bump];
    let seeds: &[&[u8]] = &[OpenWeightsPool::SEED, &bump];
    for (i, e) in entries.iter().enumerate() {
        let model_info = &ctx.remaining_accounts[3 * i];
        let (expected, _) = Pubkey::find_program_address(&[ModelEntry::SEED, &e.manifest_root], &crate::ID);
        require!(model_info.key() == expected, CuspError::EntryAccountsMismatch);
        let model: Account<'info, ModelEntry> = Account::try_from(model_info)?;
        require!(model.claim.state == ClaimState::Claimed, CuspError::NotClaimed);
        let dv = &ctx.remaining_accounts[3 * i + 1];
        let vault = &ctx.remaining_accounts[3 * i + 2];
        let v = credit(dv, vault, e, epoch, now, true)?;
        pay_from_pda(
            &ctx.accounts.token_program,
            ctx.accounts.vault.to_account_info(),
            ctx.accounts.usdc_mint.to_account_info(),
            ctx.accounts.usdc_mint.decimals,
            vault.clone(),
            ctx.accounts.pool.to_account_info(),
            &[seeds],
            e.amount,
        )?;
        v.exit(&crate::ID)?;
    }
    let pool = &mut ctx.accounts.pool;
    pool.paid = pool.paid.checked_add(total).ok_or(CuspError::Overflow)?;
    emit!(DevVaultsFunded { epoch, total, entries: entries.len() as u32, from_pool: true });
    Ok(())
}
