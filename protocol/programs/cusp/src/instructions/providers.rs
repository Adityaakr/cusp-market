//! Providers join without a listing process: one transaction with `register_provider` (stake ≥ `min_stake`, moved
//! into a stake vault owned by the provider's PDA) and `add_receipt_key` for each node key, then `upsert_offer` per
//! model. The verifier admits them by setting the status; nobody else gates the listing.
//!
//! Stake is in the settlement mint (`Config.usdc_mint`) or in a mint the admin allowed with `allow_stake_mint`, whose
//! `StakeMint` PDA the registration passes as its one remaining account. The stake vault keeps the mint it was
//! created with, and `add_stake`, `request_unstake` and `withdraw_stake` move only that mint.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{Leg2ChannelSet, ProviderRegistered, ProviderStatusSet, ProviderUpdated, ReceiptKeyAdded, ReceiptKeyRemoved, StakeChanged},
    instructions::shared::{check_optional_string, check_string, pay_from_pda, pay_from_user, require_live},
    state::*,
};

#[derive(Accounts)]
pub struct RegisterProvider<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = authority, space = 8 + Provider::INIT_SPACE, seeds = [Provider::SEED, authority.key().as_ref()], bump)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(init, payer = authority, seeds = [Provider::STAKE_SEED, authority.key().as_ref()], bump, token::mint = usdc_mint, token::authority = provider, token::token_program = token_program)]
    pub stake_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = authority)]
    pub authority_usdc: Box<Account<'info, TokenAccount>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handle_register_provider(ctx: Context<RegisterProvider>, name: String, manifest_uri: String, manifest_hash: [u8; 32], stake: u64) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    check_string(&name, MAX_NAME)?;
    check_optional_string(&manifest_uri, MAX_URI)?;
    require!(stake >= ctx.accounts.config.min_stake, CuspError::StakeTooSmall);
    check_stake_mint(&ctx.accounts.config, &ctx.accounts.usdc_mint.key(), ctx.remaining_accounts, ctx.program_id)?;
    pay_from_user(
        &ctx.accounts.token_program,
        ctx.accounts.authority_usdc.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.stake_vault.to_account_info(),
        ctx.accounts.authority.to_account_info(),
        stake,
    )?;
    let now = Clock::get()?.unix_timestamp;
    let p = &mut ctx.accounts.provider;
    p.authority = ctx.accounts.authority.key();
    p.name = name.clone();
    p.manifest_uri = manifest_uri;
    p.manifest_hash = manifest_hash;
    p.status = ProviderStatus::Registered;
    p.status_at = now;
    p.stake_vault = ctx.accounts.stake_vault.key();
    p.stake = stake;
    p.registered_at = now;
    p.bump = ctx.bumps.provider;
    p.vault_bump = ctx.bumps.stake_vault;
    let c = &mut ctx.accounts.config;
    c.providers = c.providers.checked_add(1).ok_or(CuspError::Overflow)?;
    emit!(ProviderRegistered { authority: p.authority, name, stake });
    Ok(())
}

#[derive(Accounts)]
pub struct UpdateProvider<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::NotProvider)]
    pub provider: Box<Account<'info, Provider>>,
}

/// Name, node manifest and the optional 8004 agent asset. `None` keeps a field.
pub fn handle_update_provider(ctx: Context<UpdateProvider>, name: Option<String>, manifest_uri: Option<String>, manifest_hash: Option<[u8; 32]>, agent_asset: Option<Pubkey>) -> Result<()> {
    let p = &mut ctx.accounts.provider;
    if let Some(n) = name {
        check_string(&n, MAX_NAME)?;
        p.name = n;
    }
    if let Some(u) = manifest_uri {
        check_optional_string(&u, MAX_URI)?;
        p.manifest_uri = u;
    }
    if let Some(h) = manifest_hash {
        p.manifest_hash = h;
    }
    if let Some(a) = agent_asset {
        p.agent_asset = a;
    }
    emit!(ProviderUpdated { authority: p.authority });
    Ok(())
}

#[derive(Accounts)]
pub struct AddReceiptKey<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// The receipt key signs too, so nobody can squat another node's key (one key belongs to one provider).
    pub key: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::NotProvider)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(init, payer = authority, space = 8 + ReceiptKey::INIT_SPACE, seeds = [ReceiptKey::SEED, key.key().as_ref()], bump)]
    pub receipt_key: Box<Account<'info, ReceiptKey>>,
    pub system_program: Program<'info, System>,
}

pub fn handle_add_receipt_key(ctx: Context<AddReceiptKey>) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    let p = &mut ctx.accounts.provider;
    require!(p.receipt_keys < MAX_RECEIPT_KEYS, CuspError::TooManyReceiptKeys);
    p.receipt_keys += 1;
    let k = &mut ctx.accounts.receipt_key;
    k.provider = p.authority;
    k.key = ctx.accounts.key.key();
    k.added_at = Clock::get()?.unix_timestamp;
    k.bump = ctx.bumps.receipt_key;
    emit!(ReceiptKeyAdded { provider: p.authority, key: k.key });
    Ok(())
}

#[derive(Accounts)]
pub struct RemoveReceiptKey<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::NotProvider)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut, close = authority, seeds = [ReceiptKey::SEED, receipt_key.key.as_ref()], bump = receipt_key.bump, constraint = receipt_key.provider == authority.key() @ CuspError::NotProvider)]
    pub receipt_key: Box<Account<'info, ReceiptKey>>,
}

/// Revokes a node key (lost machine, rotation). The rent goes back to the provider.
pub fn handle_remove_receipt_key(ctx: Context<RemoveReceiptKey>) -> Result<()> {
    let p = &mut ctx.accounts.provider;
    p.receipt_keys = p.receipt_keys.saturating_sub(1);
    emit!(ReceiptKeyRemoved { provider: p.authority, key: ctx.accounts.receipt_key.key });
    Ok(())
}

/// The settlement mint, or one the admin allowed: its `StakeMint` PDA must be the first remaining account.
fn check_stake_mint(config: &Config, mint: &Pubkey, remaining: &[AccountInfo], program_id: &Pubkey) -> Result<()> {
    if *mint == config.usdc_mint {
        return Ok(());
    }
    let allowed = remaining.first().ok_or(CuspError::InvalidMint)?;
    let (pda, _) = Pubkey::find_program_address(&[StakeMint::SEED, mint.as_ref()], program_id);
    require_keys_eq!(*allowed.key, pda, CuspError::InvalidMint);
    require_keys_eq!(*allowed.owner, *program_id, CuspError::InvalidMint);
    let data = allowed.try_borrow_data()?;
    require!(data.len() >= 8 && data[..8] == *StakeMint::DISCRIMINATOR, CuspError::InvalidMint);
    Ok(())
}

#[derive(Accounts)]
pub struct ProviderStake<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::NotProvider, has_one = stake_vault @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    /// The provider's own vault: its mint is the provider's stake mint.
    #[account(mut, constraint = stake_vault.mint == usdc_mint.key() @ CuspError::InvalidMint)]
    pub stake_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = authority)]
    pub authority_usdc: Box<Account<'info, TokenAccount>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
}

fn stake_changed(p: &Provider) -> StakeChanged {
    StakeChanged { provider: p.authority, stake: p.stake, unbonding_amount: p.unbonding_amount, unbonding_at: p.unbonding_at, status: p.status }
}

/// Tops up stake. An exiting provider back at the minimum returns to `Registered` and goes through admission again.
pub fn handle_add_stake(ctx: Context<ProviderStake>, amount: u64) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    require!(amount > 0, CuspError::ZeroAmount);
    pay_from_user(
        &ctx.accounts.token_program,
        ctx.accounts.authority_usdc.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.stake_vault.to_account_info(),
        ctx.accounts.authority.to_account_info(),
        amount,
    )?;
    let min = ctx.accounts.config.min_stake;
    let p = &mut ctx.accounts.provider;
    p.stake = p.stake.checked_add(amount).ok_or(CuspError::Overflow)?;
    if p.status == ProviderStatus::Exiting && p.stake >= min {
        p.status = ProviderStatus::Registered;
        p.status_at = Clock::get()?.unix_timestamp;
    }
    emit!(stake_changed(p));
    Ok(())
}

/// Starts unbonding `amount`. A second request adds to the amount and restarts the clock. Falling below the minimum
/// stake marks the provider `Exiting`, so it stops being routed at once. Works while paused.
pub fn handle_request_unstake(ctx: Context<ProviderStake>, amount: u64) -> Result<()> {
    require!(amount > 0, CuspError::ZeroAmount);
    let (min, wait) = (ctx.accounts.config.min_stake, ctx.accounts.config.unbonding_secs);
    let now = Clock::get()?.unix_timestamp;
    let p = &mut ctx.accounts.provider;
    require!(amount <= p.stake, CuspError::InsufficientStake);
    p.stake -= amount;
    p.unbonding_amount = p.unbonding_amount.checked_add(amount).ok_or(CuspError::Overflow)?;
    p.unbonding_at = now.checked_add(wait).ok_or(CuspError::Overflow)?;
    if p.stake < min && p.status != ProviderStatus::Suspended {
        p.status = ProviderStatus::Exiting;
        p.status_at = now;
    }
    emit!(stake_changed(p));
    Ok(())
}

/// Pays out everything that has finished unbonding. Works while paused: it is the provider's own money.
pub fn handle_withdraw_stake(ctx: Context<ProviderStake>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let amount = ctx.accounts.provider.unbonding_amount;
    require!(amount > 0, CuspError::NothingUnbonding);
    require!(now >= ctx.accounts.provider.unbonding_at, CuspError::StillUnbonding);
    let authority = ctx.accounts.authority.key();
    let bump = [ctx.accounts.provider.bump];
    let seeds: &[&[u8]] = &[Provider::SEED, authority.as_ref(), &bump];
    pay_from_pda(
        &ctx.accounts.token_program,
        ctx.accounts.stake_vault.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.authority_usdc.to_account_info(),
        ctx.accounts.provider.to_account_info(),
        &[seeds],
        amount,
    )?;
    let p = &mut ctx.accounts.provider;
    p.unbonding_amount = 0;
    emit!(stake_changed(p));
    Ok(())
}

#[derive(Accounts)]
pub struct SetProviderStatus<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [Provider::SEED, provider.authority.as_ref()], bump = provider.bump)]
    pub provider: Box<Account<'info, Provider>>,
}

/// An attestor admits (`Probation`, `Active`), demotes or suspends a provider, publishing the reason off chain and
/// its hash here. `Exiting` follows only from the provider's own stake: an exiting provider can only be suspended.
/// A suspended provider that unstaked below the minimum keeps the status `Suspended`, so every status but `Suspended`
/// also needs the minimum stake: otherwise lifting the suspension would list a provider with nothing at stake.
pub fn handle_set_provider_status(ctx: Context<SetProviderStatus>, status: ProviderStatus, reason_hash: [u8; 32]) -> Result<()> {
    let who = ctx.accounts.signer.key();
    require!(ctx.accounts.config.is_attestor(&who), CuspError::NotAttestor);
    require!(status != ProviderStatus::Exiting, CuspError::InvalidStatus);
    let min = ctx.accounts.config.min_stake;
    let p = &mut ctx.accounts.provider;
    require!(p.status != ProviderStatus::Exiting || status == ProviderStatus::Suspended, CuspError::InvalidStatus);
    require!(status == ProviderStatus::Suspended || p.stake >= min, CuspError::StakeTooSmall);
    p.status = status;
    p.status_reason = reason_hash;
    p.status_at = Clock::get()?.unix_timestamp;
    emit!(ProviderStatusSet { provider: p.authority, status, reason_hash, by: who });
    Ok(())
}

#[derive(Accounts)]
pub struct SetLeg2Channel<'info> {
    pub operator: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [Provider::SEED, provider.authority.as_ref()], bump = provider.bump)]
    pub provider: Box<Account<'info, Provider>>,
}

/// The operator records the CUSP-funded Foundation channel that pays this provider (leg 2), so the node and anyone
/// else can find and watch it.
pub fn handle_set_leg2_channel(ctx: Context<SetLeg2Channel>, channel: Pubkey) -> Result<()> {
    require!(ctx.accounts.config.is_operator(&ctx.accounts.operator.key()), CuspError::NotOperator);
    let p = &mut ctx.accounts.provider;
    p.leg2_channel = channel;
    emit!(Leg2ChannelSet { provider: p.authority, channel });
    Ok(())
}
