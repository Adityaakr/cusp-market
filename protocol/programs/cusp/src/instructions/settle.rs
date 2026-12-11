//! Window-end settlement: missed tokens are refunded at the clearing price with a penalty slashed from the bond,
//! the escrow for claims nobody called is paid to the provider, the bond is unlocked and the Score updated.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{BlockSettled, RefundClaimed},
    instructions::shared::pay_from_pda,
    math::{mul_div, score_bps, settle_split},
    state::*,
};

#[derive(Accounts)]
pub struct SettleBlock<'info> {
    pub cranker: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = block.provider @ CuspError::WrongAccount, has_one = bond_vault @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = provider_usdc.mint == usdc_mint.key() && provider_usdc.owner == block.provider_authority @ CuspError::WrongAccount)]
    pub provider_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Permissionless after the window and its grace period.
pub fn handle_settle_block(ctx: Context<SettleBlock>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let block = &mut ctx.accounts.block;
    let provider = &mut ctx.accounts.provider;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(now > block.window_end.saturating_add(ctx.accounts.config.settle_grace_secs), CuspError::WindowNotOver);

    let escrow_remaining = block.escrow_total().saturating_sub(block.escrow_released);
    let s = settle_split(block.missed, block.clearing_price, escrow_remaining, block.bond_locked, ctx.accounts.config.penalty_bps)?;
    let tp = &ctx.accounts.token_program;
    let usdc = ctx.accounts.usdc_mint.to_account_info();
    let dec = ctx.accounts.usdc_mint.decimals;

    if s.bond_take > 0 {
        let authority = provider.authority;
        let pbump = [provider.bump];
        let pseeds: &[&[u8]] = &[Provider::SEED, authority.as_ref(), &pbump];
        pay_from_pda(tp, ctx.accounts.bond_vault.to_account_info(), usdc.clone(), dec, ctx.accounts.escrow.to_account_info(), provider.to_account_info(), &[pseeds], s.bond_take)?;
    }
    if s.to_provider > 0 {
        let provider_key = block.provider;
        let id = block.block_id.to_le_bytes();
        let bump = [block.bump];
        let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
        pay_from_pda(tp, ctx.accounts.escrow.to_account_info(), usdc, dec, ctx.accounts.provider_usdc.to_account_info(), block.to_account_info(), &[seeds], s.to_provider)?;
        block.escrow_released += s.to_provider;
    }

    let expired = block.sold.saturating_sub(block.delivered).saturating_sub(block.missed);
    provider.bond_total -= s.bond_take;
    provider.bond_locked -= block.bond_locked;
    provider.bond_slashed += s.bond_take;
    provider.tokens_expired += expired;
    provider.blocks_settled += 1;
    if block.missed > 0 {
        provider.blocks_slashed += 1;
    }
    provider.score_bps = score_bps(provider);

    block.bond_slashed = s.bond_take;
    block.bond_locked = 0;
    block.expired = expired;
    block.refund_pool = s.refund_pool;
    block.refund_part = s.refund_part;
    block.penalty_part = s.penalty_part;
    block.settled_at = now;
    block.state = BlockState::Settled;
    emit!(BlockSettled {
        block: block.key(),
        provider: provider.key(),
        delivered: block.delivered,
        missed: block.missed,
        expired,
        slashed: s.bond_take,
        refund_pool: s.refund_pool,
        paid_to_provider: s.to_provider
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ClaimRefund<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, seeds = [Channel::SEED, block.key().as_ref(), owner.key().as_ref()], bump = channel.bump, has_one = owner @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = owner)]
    pub owner_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// The holder of missed tokens takes its pro-rata share of the refund pool: the clearing-price refund plus the
/// penalty slashed from the bond.
pub fn handle_claim_refund(ctx: Context<ClaimRefund>) -> Result<()> {
    let block = &mut ctx.accounts.block;
    let channel = &mut ctx.accounts.channel;
    require!(block.state == BlockState::Settled, CuspError::WrongBlockState);
    require!(channel.missed > 0, CuspError::NothingToRefund);
    require!(!channel.refund_paid, CuspError::RefundAlreadyPaid);
    let amount = mul_div(block.refund_pool, channel.missed, block.missed);
    let provider_key = block.provider;
    let id = block.block_id.to_le_bytes();
    let bump = [block.bump];
    let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
    pay_from_pda(
        &ctx.accounts.token_program,
        ctx.accounts.escrow.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.owner_usdc.to_account_info(),
        block.to_account_info(),
        &[seeds],
        amount,
    )?;
    channel.refund_paid = true;
    block.refunds_paid += amount;
    emit!(RefundClaimed { channel: channel.key(), owner: channel.owner, amount });
    Ok(())
}
