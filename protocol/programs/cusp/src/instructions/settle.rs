//! Window-end settlement: missed tokens are refunded at the clearing price with a penalty slashed from the bond,
//! the escrow for claims nobody called is credited to the provider, the bond is unlocked and the Score updated.
//! Once everything that depends on a block is gone, its accounts are closed and the rent goes back to the provider.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{BlockClosed, BlockSettled, RefundClaimed},
    instructions::shared::{close_pda_token_account, credit_provider, pay_from_pda, require_live},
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
    pub token_program: Program<'info, Token>,
}

/// Permissionless after the window and its grace period.
pub fn handle_settle_block(ctx: Context<SettleBlock>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require_live(&ctx.accounts.config)?;
    let block = &mut ctx.accounts.block;
    let provider = &mut ctx.accounts.provider;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(now > block.window_end.saturating_add(block.settle_grace_secs), CuspError::WindowNotOver);

    let escrow_remaining = block.escrow_total().saturating_sub(block.escrow_released);
    let s = settle_split(block.missed, block.clearing_price, escrow_remaining, block.bond_locked, block.penalty_bps)?;
    let tp = &ctx.accounts.token_program;
    let usdc = ctx.accounts.usdc_mint.to_account_info();
    let dec = ctx.accounts.usdc_mint.decimals;

    if s.bond_take > 0 {
        let authority = provider.authority;
        let pbump = [provider.bump];
        let pseeds: &[&[u8]] = &[Provider::SEED, authority.as_ref(), &pbump];
        pay_from_pda(tp, ctx.accounts.bond_vault.to_account_info(), usdc.clone(), dec, ctx.accounts.escrow.to_account_info(), provider.to_account_info(), &[pseeds], s.bond_take)?;
        provider.bond_total = provider.bond_total.checked_sub(s.bond_take).ok_or(CuspError::Overflow)?;
    }
    if s.to_provider > 0 {
        let provider_key = block.provider;
        let id = block.block_id.to_le_bytes();
        let bump = [block.bump];
        let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
        credit_provider(tp, ctx.accounts.escrow.to_account_info(), usdc, dec, ctx.accounts.bond_vault.to_account_info(), block.to_account_info(), &[seeds], provider, s.to_provider)?;
        block.escrow_released += s.to_provider;
    }

    let expired = block.sold.saturating_sub(block.delivered).saturating_sub(block.missed);
    provider.bond_locked = provider.bond_locked.saturating_sub(block.bond_locked);
    provider.bond_slashed = provider.bond_slashed.checked_add(s.bond_take).ok_or(CuspError::Overflow)?;
    provider.tokens_expired = provider.tokens_expired.checked_add(expired).ok_or(CuspError::Overflow)?;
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
    /// Anyone: the refund always goes to the channel owner's USDC account.
    pub cranker: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, has_one = block @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, constraint = owner_usdc.owner == channel.owner @ CuspError::WrongAccount)]
    pub owner_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// The holder of missed tokens takes its pro-rata share of the refund pool: the clearing-price refund plus the
/// penalty slashed from the bond. Works while paused: it is an exit.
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
    block.refunds_claimed += 1;
    emit!(RefundClaimed { channel: channel.key(), owner: channel.owner, amount });
    Ok(())
}

#[derive(Accounts)]
pub struct CloseBlock<'info> {
    pub cranker: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount, has_one = treasury @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    /// CHECK: the provider authority that paid for the block's accounts; receives their rent.
    #[account(mut, address = block.provider_authority @ CuspError::WrongAccount)]
    pub provider_authority: UncheckedAccount<'info>,
    #[account(mut, close = provider_authority, has_one = escrow @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, close = provider_authority, seeds = [BidBook::SEED, block.key().as_ref()], bump = book.bump)]
    pub book: Box<Account<'info, BidBook>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub treasury: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Permissionless. Closes a finished block once nothing depends on it: every bid settled, every channel and listing
/// closed, every refund claimed. Rounding dust left in escrow goes to the treasury; the block, its bid book and its
/// escrow account return their rent to the provider. The claim mint stays (SPL mints cannot be closed).
pub fn handle_close_block(ctx: Context<CloseBlock>) -> Result<()> {
    let block = &ctx.accounts.block;
    let done = match block.state {
        BlockState::Cancelled => true,
        BlockState::Settled => block.refunds_claimed == block.refund_channels,
        _ => false,
    };
    require!(
        done && block.bids_settled == block.bids_committed && block.open_channels == 0 && block.open_listings == 0,
        CuspError::BlockNotClosable
    );
    let provider_key = block.provider;
    let id = block.block_id.to_le_bytes();
    let bump = [block.bump];
    let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
    let tp = &ctx.accounts.token_program;
    let dust = ctx.accounts.escrow.amount;
    pay_from_pda(
        tp,
        ctx.accounts.escrow.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.treasury.to_account_info(),
        block.to_account_info(),
        &[seeds],
        dust,
    )?;
    close_pda_token_account(tp, ctx.accounts.escrow.to_account_info(), ctx.accounts.provider_authority.to_account_info(), block.to_account_info(), &[seeds])?;
    emit!(BlockClosed { block: block.key(), dust_to_treasury: dust });
    Ok(())
}
