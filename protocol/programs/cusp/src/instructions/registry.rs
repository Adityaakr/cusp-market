//! Registry: models (with their developers' funding route) and bonded providers. Both are permissionless.
//!
//! A provider's endpoints, regions and models live in its manifest, off chain; the chain holds the manifest's hash,
//! the keys its nodes sign receipts with, and the key it co-signs payout statements with.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{BondChanged, DevFeesClaimed, ModelRegistered, ModelVerified, ProviderRegistered, ProviderUpdated},
    instructions::shared::{pay_from_pda, pay_from_user, require_live, require_not_frozen},
    math::{model_hash, score_bps},
    state::*,
};

#[event_cpi]
#[derive(Accounts)]
#[instruction(model_hash: [u8; 32])]
pub struct RegisterModel<'info> {
    #[account(mut)]
    pub registrar: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = registrar, space = 8 + ModelEntry::INIT_SPACE, seeds = [ModelEntry::SEED, model_hash.as_ref()], bump)]
    pub model: Box<Account<'info, ModelEntry>>,
    pub system_program: Program<'info, System>,
}

pub fn handle_register_model(
    ctx: Context<RegisterModel>,
    model_hash_arg: [u8; 32],
    model_id: String,
    weights_hash: [u8; 32],
    developer: Pubkey,
    dev_share_bps: u16,
) -> Result<()> {
    require!(!model_id.is_empty() && model_id.len() <= MAX_MODEL_ID, CuspError::StringTooLong);
    require!(model_hash(&model_id) == model_hash_arg, CuspError::ModelHashMismatch);
    let config = &mut ctx.accounts.config;
    require_live(config, Clock::get()?.unix_timestamp)?;
    require!(dev_share_bps <= config.max_dev_share_bps, CuspError::DevShareTooHigh);
    let m = &mut ctx.accounts.model;
    m.model_id = model_id.clone();
    m.weights_hash = weights_hash;
    m.developer = developer;
    m.dev_share_bps = dev_share_bps;
    m.registrar = ctx.accounts.registrar.key();
    m.registered_at = Clock::get()?.unix_timestamp;
    m.bump = ctx.bumps.model;
    config.models += 1;
    let key = m.key();
    emit_cpi!(ModelRegistered { model: key, model_id, developer, dev_share_bps });
    Ok(())
}

/// The registered developer can move its payout address or change its share within the protocol maximum. Moving
/// the address clears verification until the admin confirms the new one.
#[derive(Accounts)]
pub struct UpdateModel<'info> {
    pub developer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = developer @ CuspError::WrongAccount)]
    pub model: Box<Account<'info, ModelEntry>>,
}

pub fn handle_update_model(ctx: Context<UpdateModel>, new_developer: Pubkey, dev_share_bps: u16) -> Result<()> {
    require!(dev_share_bps <= ctx.accounts.config.max_dev_share_bps, CuspError::DevShareTooHigh);
    let m = &mut ctx.accounts.model;
    if new_developer != m.developer {
        m.verified = false;
    }
    m.developer = new_developer;
    m.dev_share_bps = dev_share_bps;
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct VerifyModel<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = admin @ CuspError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub model: Box<Account<'info, ModelEntry>>,
}

/// Registration stays open to anyone, but the developer share is only paid on models whose developer route the
/// admin has confirmed. That stops someone from registering a popular model id to collect its developer's fees.
pub fn handle_verify_model(ctx: Context<VerifyModel>, verified: bool) -> Result<()> {
    let m = &mut ctx.accounts.model;
    m.verified = verified;
    let key = m.key();
    emit_cpi!(ModelVerified { model: key, verified });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct ClaimDevFees<'info> {
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount, has_one = treasury @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(mut)]
    pub treasury: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, constraint = developer_usdc.owner == model.developer @ CuspError::WrongAccount)]
    pub developer_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Permissionless: pays a model's accrued developer fees from the treasury to the developer's USDC account.
pub fn handle_claim_dev_fees(ctx: Context<ClaimDevFees>) -> Result<()> {
    require_not_frozen(&ctx.accounts.config, Clock::get()?.unix_timestamp)?;
    let amount = ctx.accounts.model.dev_owed;
    require!(amount > 0, CuspError::NothingToClaim);
    let bump = [ctx.accounts.config.bump];
    let seeds: &[&[u8]] = &[Config::SEED, &bump];
    pay_from_pda(
        &ctx.accounts.token_program,
        ctx.accounts.treasury.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.developer_usdc.to_account_info(),
        ctx.accounts.config.to_account_info(),
        &[seeds],
        amount,
    )?;
    let m = &mut ctx.accounts.model;
    m.dev_owed = 0;
    let c = &mut ctx.accounts.config;
    c.dev_owed = c.dev_owed.saturating_sub(amount);
    c.dev_fees_paid = c.dev_fees_paid.checked_add(amount).ok_or(CuspError::Overflow)?;
    let (key, developer) = (m.key(), m.developer);
    emit_cpi!(DevFeesClaimed { model: key, developer, amount });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct RegisterProvider<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = authority, space = 8 + Provider::INIT_SPACE, seeds = [Provider::SEED, authority.key().as_ref()], bump)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(init, payer = authority, seeds = [Provider::BOND_SEED, provider.key().as_ref()], bump, token::mint = usdc_mint, token::authority = provider, token::token_program = token_program)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = authority)]
    pub authority_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Unused receipt-signer slots hold the default key.
fn signer_slots(keys: &[Pubkey]) -> Result<[Pubkey; MAX_RECEIPT_SIGNERS]> {
    require!(keys.len() <= MAX_RECEIPT_SIGNERS, CuspError::TooManySigners);
    let mut slots = [Pubkey::default(); MAX_RECEIPT_SIGNERS];
    slots[..keys.len()].copy_from_slice(keys);
    Ok(slots)
}

pub fn handle_register_provider(
    ctx: Context<RegisterProvider>,
    name: String,
    manifest_hash: [u8; 32],
    receipt_signers: Vec<Pubkey>,
    statement_signer: Pubkey,
    bond: u64,
) -> Result<()> {
    require!(name.len() <= MAX_NAME, CuspError::StringTooLong);
    let slots = signer_slots(&receipt_signers)?;
    let config = &mut ctx.accounts.config;
    require_live(config, Clock::get()?.unix_timestamp)?;
    require!(bond >= config.min_provider_bond && bond > 0, CuspError::BondTooSmall);
    pay_from_user(
        &ctx.accounts.token_program,
        ctx.accounts.authority_usdc.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.bond_vault.to_account_info(),
        ctx.accounts.authority.to_account_info(),
        bond,
    )?;
    let p = &mut ctx.accounts.provider;
    p.authority = ctx.accounts.authority.key();
    p.receipt_signers = slots;
    p.statement_signer = statement_signer;
    p.manifest_hash = manifest_hash;
    p.name = name;
    p.bond_vault = ctx.accounts.bond_vault.key();
    p.bond_total = bond;
    p.registered_at = Clock::get()?.unix_timestamp;
    p.bump = ctx.bumps.provider;
    p.vault_bump = ctx.bumps.bond_vault;
    p.score_bps = score_bps(p);
    config.providers += 1;
    let (key, authority) = (p.key(), p.authority);
    emit_cpi!(ProviderRegistered { provider: key, authority, bond });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct ProviderBond<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::WrongAccount, has_one = bond_vault @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = authority)]
    pub authority_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_top_up_bond(ctx: Context<ProviderBond>, amount: u64) -> Result<()> {
    require!(amount > 0, CuspError::ZeroAmount);
    pay_from_user(
        &ctx.accounts.token_program,
        ctx.accounts.authority_usdc.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.bond_vault.to_account_info(),
        ctx.accounts.authority.to_account_info(),
        amount,
    )?;
    let p = &mut ctx.accounts.provider;
    p.bond_total = p.bond_total.checked_add(amount).ok_or(CuspError::Overflow)?;
    let ev = BondChanged { provider: p.key(), bond_total: p.bond_total, bond_locked: p.bond_locked };
    emit_cpi!(ev);
    Ok(())
}

/// Only the free part of the bond can leave; what is locked against live blocks stays until they settle.
pub fn handle_withdraw_bond(ctx: Context<ProviderBond>, amount: u64) -> Result<()> {
    require_not_frozen(&ctx.accounts.config, Clock::get()?.unix_timestamp)?;
    require!(amount > 0, CuspError::ZeroAmount);
    require!(amount <= ctx.accounts.provider.free_bond(), CuspError::InsufficientBond);
    let authority = ctx.accounts.authority.key();
    let bump = [ctx.accounts.provider.bump];
    let seeds: &[&[u8]] = &[Provider::SEED, authority.as_ref(), &bump];
    pay_from_pda(
        &ctx.accounts.token_program,
        ctx.accounts.bond_vault.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.authority_usdc.to_account_info(),
        ctx.accounts.provider.to_account_info(),
        &[seeds],
        amount,
    )?;
    let p = &mut ctx.accounts.provider;
    p.bond_total = p.bond_total.checked_sub(amount).ok_or(CuspError::Overflow)?;
    let ev = BondChanged { provider: p.key(), bond_total: p.bond_total, bond_locked: p.bond_locked };
    emit_cpi!(ev);
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct UpdateProvider<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
}

/// Change the name, the manifest hash (after publishing a new manifest), the receipt keys (rotation: add the new
/// key, deploy it, then drop the old one) or the statement key. Takes effect at once.
pub fn handle_update_provider(
    ctx: Context<UpdateProvider>,
    name: Option<String>,
    manifest_hash: Option<[u8; 32]>,
    receipt_signers: Option<Vec<Pubkey>>,
    statement_signer: Option<Pubkey>,
) -> Result<()> {
    let p = &mut ctx.accounts.provider;
    if let Some(n) = name {
        require!(n.len() <= MAX_NAME, CuspError::StringTooLong);
        p.name = n;
    }
    if let Some(h) = manifest_hash {
        p.manifest_hash = h;
    }
    if let Some(keys) = receipt_signers {
        p.receipt_signers = signer_slots(&keys)?;
    }
    if let Some(s) = statement_signer {
        p.statement_signer = s;
    }
    let ev = ProviderUpdated { provider: p.key(), manifest_hash: p.manifest_hash, statement_signer: p.statement_signer };
    emit_cpi!(ev);
    Ok(())
}
