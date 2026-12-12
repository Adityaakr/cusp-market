//! Window-end settlement: missed tokens are refunded at the clearing price with a penalty slashed from the bond,
//! the escrow for claims nobody called is paid to the provider in proportion to its measured availability (the rest
//! is held for the holders of those expired claims), the bond is unlocked and the Score updated. `sweep_fees` moves
//! a block's accrued fees to the treasury and rolls its numbers up into the model and config counters. Once
//! everything that depends on a block is gone, its accounts are closed and the rent goes back to the provider.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{BlockClosed, BlockSettled, ExpiryRedeemed, FeesSwept, RefundClaimed},
    instructions::shared::{close_pda_token_account, credit_provider, pay_from_pda, require_live, require_not_frozen},
    math::{bps_floor, mul_div, score_bps, settle_split},
    state::*,
};

#[event_cpi]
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

/// Permissionless after the window and its grace period, once no managed settlement is still locked.
pub fn handle_settle_block(ctx: Context<SettleBlock>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    require_live(config, now)?;
    let block = &mut ctx.accounts.block;
    let provider = &mut ctx.accounts.provider;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(block.clock(config, now) > block.window_end.saturating_add(block.settle_grace_secs), CuspError::WindowNotOver);
    require!(block.pending_settlements == 0, CuspError::SettlementPending);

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
    // P-17: escrow for expired claims is paid out in proportion to the provider's availability. The rest is held
    // for the holders of those claims, so a provider that turns requests away cannot keep the escrow by letting
    // them expire.
    let expired = block.sold.saturating_sub(block.delivered).saturating_sub(block.missed);
    let (paid, withheld) = if expired > 0 {
        let paid = bps_floor(s.to_provider, block.availability_bps);
        (paid, s.to_provider - paid)
    } else {
        (s.to_provider, 0)
    };
    if paid > 0 {
        let provider_key = block.provider;
        let id = block.block_id.to_le_bytes();
        let bump = [block.bump];
        let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
        credit_provider(tp, ctx.accounts.escrow.to_account_info(), usdc, dec, ctx.accounts.bond_vault.to_account_info(), block.to_account_info(), &[seeds], provider, paid)?;
        block.escrow_released += paid;
    }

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
    block.expiry_pool = withheld;
    block.settled_at = now;
    block.state = BlockState::Settled;
    let ev = BlockSettled {
        block: block.key(),
        provider: provider.key(),
        delivered: block.delivered,
        missed: block.missed,
        expired,
        slashed: s.bond_take,
        refund_pool: s.refund_pool,
        paid_to_provider: paid,
        expiry_pool: withheld,
    };
    emit_cpi!(ev);
    Ok(())
}

#[event_cpi]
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
    require_not_frozen(&ctx.accounts.config, Clock::get()?.unix_timestamp)?;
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
    let (key, owner) = (channel.key(), channel.owner);
    emit_cpi!(RefundClaimed { channel: key, owner, amount });
    Ok(())
}

#[event_cpi]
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
/// closed, every refund claimed, its fees swept, and either every expired claim redeemed or the redemption period
/// over. What is left in escrow (rounding dust, and expired escrow nobody redeemed in time) goes to the treasury;
/// the block, its bid book and its escrow account return their rent to the provider. The claim mint stays (SPL
/// mints cannot be closed).
pub fn handle_close_block(ctx: Context<CloseBlock>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require_not_frozen(&ctx.accounts.config, now)?;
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
    require!(!block.needs_sweep(), CuspError::FeesNotSwept);
    require!(
        block.expiry_unredeemed() == 0 || block.expiry_redeemed >= block.expired || now >= block.settled_at.saturating_add(block.expiry_claim_secs),
        CuspError::ExpiryClaimOpen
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
    let key = block.key();
    emit_cpi!(BlockClosed { block: key, dust_to_treasury: dust });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct SweepFees<'info> {
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount, has_one = treasury @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount, has_one = model @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut)]
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub treasury: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Permissionless, any time: moves a block's accrued fees from its escrow to the treasury, books the developer's
/// share as owed to the model, and rolls the block's sold and delivered tokens and its existence into the model and
/// config counters. This is the only path that writes those shared accounts for a block, so a keeper can batch it.
pub fn handle_sweep_fees(ctx: Context<SweepFees>) -> Result<()> {
    require_not_frozen(&ctx.accounts.config, Clock::get()?.unix_timestamp)?;
    let block = &mut ctx.accounts.block;
    let fees = block.fees_accrued - block.fees_swept;
    let dev_fees = block.dev_fees_accrued - block.dev_fees_swept;
    if fees > 0 {
        let provider_key = block.provider;
        let id = block.block_id.to_le_bytes();
        let bump = [block.bump];
        let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
        pay_from_pda(
            &ctx.accounts.token_program,
            ctx.accounts.escrow.to_account_info(),
            ctx.accounts.usdc_mint.to_account_info(),
            ctx.accounts.usdc_mint.decimals,
            ctx.accounts.treasury.to_account_info(),
            block.to_account_info(),
            &[seeds],
            fees,
        )?;
    }
    let o = || error!(CuspError::Overflow);
    let model = &mut ctx.accounts.model;
    let config = &mut ctx.accounts.config;
    config.fees_collected = config.fees_collected.checked_add(fees).ok_or_else(o)?;
    config.dev_owed = config.dev_owed.checked_add(dev_fees).ok_or_else(o)?;
    model.dev_earned = model.dev_earned.checked_add(dev_fees).ok_or_else(o)?;
    model.dev_owed = model.dev_owed.checked_add(dev_fees).ok_or_else(o)?;
    model.tokens_sold = model.tokens_sold.checked_add(block.sold - block.synced_sold).ok_or_else(o)?;
    model.tokens_delivered = model.tokens_delivered.checked_add(block.delivered - block.synced_delivered).ok_or_else(o)?;
    if !block.counted {
        model.blocks += 1;
        config.blocks += 1;
        block.counted = true;
    }
    block.fees_swept = block.fees_accrued;
    block.dev_fees_swept = block.dev_fees_accrued;
    block.synced_sold = block.sold;
    block.synced_delivered = block.delivered;
    let (key, model_key) = (block.key(), model.key());
    emit_cpi!(FeesSwept { block: key, model: model_key, fees, dev_fees });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct RedeemExpired<'info> {
    pub holder: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = claim_mint, token::authority = holder)]
    pub holder_claims: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = holder)]
    pub holder_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// After settlement, a holder of expired claims burns them for its pro-rata share of the expired escrow the block
/// withheld from its provider. Shares are computed on cumulative totals, so rounding never pays out more than the
/// pool. An exit: it works while paused.
pub fn handle_redeem_expired(ctx: Context<RedeemExpired>, tokens: u64) -> Result<()> {
    require_not_frozen(&ctx.accounts.config, Clock::get()?.unix_timestamp)?;
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Settled, CuspError::WrongBlockState);
    require!(block.expiry_pool > 0, CuspError::NothingToRedeem);
    require!(tokens > 0, CuspError::ZeroAmount);
    let after = block.expiry_redeemed.checked_add(tokens).ok_or(CuspError::Overflow)?;
    require!(after <= block.expired, CuspError::RedeemExceedsExpired);
    let amount = mul_div(block.expiry_pool, after, block.expired) - mul_div(block.expiry_pool, block.expiry_redeemed, block.expired);
    let tp = &ctx.accounts.token_program;
    // The holder burns its own claims.
    anchor_spl::token::burn(
        CpiContext::new(
            tp.key(),
            anchor_spl::token::Burn {
                mint: ctx.accounts.claim_mint.to_account_info(),
                from: ctx.accounts.holder_claims.to_account_info(),
                authority: ctx.accounts.holder.to_account_info(),
            },
        ),
        tokens,
    )?;
    let provider_key = block.provider;
    let id = block.block_id.to_le_bytes();
    let bump = [block.bump];
    let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
    pay_from_pda(
        tp,
        ctx.accounts.escrow.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.holder_usdc.to_account_info(),
        block.to_account_info(),
        &[seeds],
        amount,
    )?;
    block.expiry_redeemed = after;
    block.expiry_paid = block.expiry_paid.checked_add(amount).ok_or(CuspError::Overflow)?;
    let key = block.key();
    let holder = ctx.accounts.holder.key();
    emit_cpi!(ExpiryRedeemed { block: key, holder, tokens, amount });
    Ok(())
}
