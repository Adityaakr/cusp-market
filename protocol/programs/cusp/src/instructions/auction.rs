//! Primary sale: list a block, sealed commit-reveal bids, uniform-price clearing with the advance paid at sale,
//! then per-bid settlement that mints claim tokens and refunds the rest of each deposit.
//!
//! None of these write the shared config, model or treasury accounts: the primary fee accrues in the block's escrow
//! and `sweep_fees` moves it, so blocks of a popular model never contend for one account.

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{Mint, Token, TokenAccount},
};

use crate::{
    error::CuspError,
    events::{AuctionCleared, BidCommitted, BidRevealed, BidSettled, BlockCancelled, BlockListed},
    instructions::shared::{credit_provider, mint_claims, pay_from_pda, pay_from_user, require_live, require_not_frozen},
    math::{bid_commitment, bps_ceil, bps_floor, clear_uniform, split_fee, throughput_covers, value_ceil},
    state::*,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ListBlockParams {
    pub quantity: u64,
    pub reserve_price: u64,
    pub min_tpm: u64,
    pub delivery_month: u32,
    pub commit_end: i64,
    pub reveal_end: i64,
    pub window_start: i64,
    pub window_end: i64,
}

#[event_cpi]
#[derive(Accounts)]
#[instruction(block_id: u64)]
pub struct ListBlock<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(init, payer = authority, space = 8 + Block::INIT_SPACE, seeds = [Block::SEED, provider.key().as_ref(), &block_id.to_le_bytes()], bump)]
    pub block: Box<Account<'info, Block>>,
    #[account(init, payer = authority, seeds = [Block::MINT_SEED, block.key().as_ref()], bump, mint::decimals = CLAIM_DECIMALS, mint::authority = block, mint::token_program = token_program)]
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = authority, seeds = [Block::ESCROW_SEED, block.key().as_ref()], bump, token::mint = usdc_mint, token::authority = block, token::token_program = token_program)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = authority, space = 8 + BidBook::INIT_SPACE, seeds = [BidBook::SEED, block.key().as_ref()], bump)]
    pub book: Box<Account<'info, BidBook>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handle_list_block(ctx: Context<ListBlock>, block_id: u64, p: ListBlockParams) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    require_live(config, now)?;
    let provider = &mut ctx.accounts.provider;
    require!(block_id == provider.next_block_id, CuspError::WrongBlockId);
    require!(p.quantity > 0 && p.reserve_price > 0, CuspError::ZeroAmount);
    require!(now < p.commit_end && p.commit_end < p.reveal_end && p.reveal_end <= p.window_start && p.window_start < p.window_end, CuspError::InvalidSchedule);
    // P-17: the throughput floor must be able to deliver the block inside its window, with the configured cover, so
    // a provider cannot list a token floor and let everything above it expire to itself.
    require!(
        throughput_covers(p.min_tpm, p.window_end - p.window_start, p.quantity, config.min_tpm_coverage_bps),
        CuspError::ThroughputFloorTooLow
    );
    // Lock the bond at the reserve now; clearing tops it up to the share of actual proceeds.
    let bond = bps_ceil(value_ceil(p.quantity, p.reserve_price)?, config.bond_bps);
    require!(bond <= provider.free_bond(), CuspError::InsufficientBond);
    provider.bond_locked = provider.bond_locked.checked_add(bond).ok_or(CuspError::Overflow)?;
    provider.next_block_id += 1;
    provider.blocks_listed += 1;

    let b = &mut ctx.accounts.block;
    b.provider = provider.key();
    b.provider_authority = provider.authority;
    b.model = ctx.accounts.model.key();
    b.block_id = block_id;
    b.claim_mint = ctx.accounts.claim_mint.key();
    b.escrow = ctx.accounts.escrow.key();
    b.quantity = p.quantity;
    b.reserve_price = p.reserve_price;
    b.min_tpm = p.min_tpm;
    b.delivery_month = p.delivery_month;
    b.commit_end = p.commit_end;
    b.reveal_end = p.reveal_end;
    b.window_start = p.window_start;
    b.window_end = p.window_end;
    b.primary_fee_bps = config.primary_fee_bps;
    b.resale_fee_bps = config.resale_fee_bps;
    b.advance_bps = config.advance_bps;
    b.bond_bps = config.bond_bps;
    b.penalty_bps = config.penalty_bps;
    b.channel_dispute_secs = config.channel_dispute_secs;
    b.settle_grace_secs = config.settle_grace_secs;
    b.clear_grace_secs = config.clear_grace_secs;
    b.max_clock_stop_secs = config.max_clock_stop_secs;
    b.expiry_claim_secs = config.expiry_claim_secs;
    b.halt_base = config.halted_secs(now);
    b.availability_bps = config.default_availability_bps;
    b.state = BlockState::Bidding;
    b.bond_locked = bond;
    b.bump = ctx.bumps.block;
    b.mint_bump = ctx.bumps.claim_mint;
    b.escrow_bump = ctx.bumps.escrow;

    let book = &mut ctx.accounts.book;
    book.block = b.key();
    book.bump = ctx.bumps.book;

    let ev = BlockListed {
        block: b.key(),
        provider: b.provider,
        model: b.model,
        quantity: b.quantity,
        reserve_price: b.reserve_price,
        delivery_month: b.delivery_month,
        window_end: b.window_end,
    };
    emit_cpi!(ev);
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct CommitBid<'info> {
    /// Pays the bid's rent (returned when the bid settles) and the bidder's claim account: the bidder, or an app
    /// that sponsors its users' accounts.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub bidder: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(init, payer = payer, space = 8 + Bid::INIT_SPACE, seeds = [Bid::SEED, block.key().as_ref(), bidder.key().as_ref()], bump)]
    pub bid: Box<Account<'info, Bid>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = bidder)]
    pub bidder_usdc: Box<Account<'info, TokenAccount>>,
    pub claim_mint: Box<Account<'info, Mint>>,
    /// Created now, so settling the bid later needs no rent from whoever cranks it.
    #[account(init_if_needed, payer = payer, associated_token::mint = claim_mint, associated_token::authority = bidder, associated_token::token_program = token_program)]
    pub bidder_claims: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// Commit phase: publish `sha256("CUSP-BID" || block || bidder || price || qty || salt)` and deposit USDC. The
/// deposit must cover the revealed bid; depositing more hides the bid's size. The protocol's minimum deposit makes
/// filling a block's bid slots expensive.
pub fn handle_commit_bid(ctx: Context<CommitBid>, commitment: [u8; 32], deposit: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Bidding, CuspError::WrongBlockState);
    require_live(config, now)?;
    require!(block.clock(config, now) < block.commit_end, CuspError::CommitClosed);
    require!(deposit > 0, CuspError::ZeroAmount);
    require!(deposit >= ctx.accounts.config.min_bid_deposit, CuspError::DepositBelowMinimum);
    require!((block.bids_committed as usize) < MAX_BIDS, CuspError::TooManyBids);
    pay_from_user(
        &ctx.accounts.token_program,
        ctx.accounts.bidder_usdc.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.escrow.to_account_info(),
        ctx.accounts.bidder.to_account_info(),
        deposit,
    )?;
    block.bids_committed += 1;
    let bid = &mut ctx.accounts.bid;
    bid.block = block.key();
    bid.bidder = ctx.accounts.bidder.key();
    bid.rent_payer = ctx.accounts.payer.key();
    bid.commitment = commitment;
    bid.deposit = deposit;
    bid.committed_at = now;
    bid.bump = ctx.bumps.bid;
    let (block_key, bidder) = (bid.block, bid.bidder);
    emit_cpi!(BidCommitted { block: block_key, bidder, deposit });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct RevealBid<'info> {
    pub bidder: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, seeds = [Bid::SEED, block.key().as_ref(), bidder.key().as_ref()], bump = bid.bump)]
    pub bid: Box<Account<'info, Bid>>,
    #[account(mut, seeds = [BidBook::SEED, block.key().as_ref()], bump = book.bump)]
    pub book: Box<Account<'info, BidBook>>,
}

/// Reveal phase, between `commit_end` and `reveal_end`. A late reveal fails; the bid then takes no part in
/// clearing and its deposit is refunded in full at settlement.
pub fn handle_reveal_bid(ctx: Context<RevealBid>, price: u64, qty: u64, salt: [u8; 32]) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    let block = &mut ctx.accounts.block;
    let bid = &mut ctx.accounts.bid;
    require_live(config, now)?;
    require!(block.state == BlockState::Bidding, CuspError::WrongBlockState);
    let t = block.clock(config, now);
    require!(t >= block.commit_end, CuspError::RevealNotOpen);
    require!(t < block.reveal_end, CuspError::RevealClosed);
    require!(!bid.revealed, CuspError::AlreadyRevealed);
    require!(bid_commitment(&block.key(), &bid.bidder, price, qty, &salt) == bid.commitment, CuspError::CommitmentMismatch);
    require!(price >= block.reserve_price, CuspError::BelowReserve);
    require!(qty > 0 && qty <= block.quantity, CuspError::InvalidQuantity);
    require!(bid.deposit >= value_ceil(qty, price)?, CuspError::InsufficientDeposit);
    bid.revealed = true;
    bid.price = price;
    bid.qty = qty;
    block.bids_revealed += 1;
    ctx.accounts.book.entries.push(BookEntry { bidder: bid.bidder, price, qty, alloc: 0 });
    let (block_key, bidder) = (block.key(), bid.bidder);
    emit_cpi!(BidRevealed { block: block_key, bidder, price, qty });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct ClearAuction<'info> {
    pub cranker: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = block.provider @ CuspError::WrongAccount, has_one = bond_vault @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    /// Read only: its verified flag and developer share price the developer's cut of the fee.
    #[account(address = block.model @ CuspError::WrongAccount)]
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, seeds = [BidBook::SEED, block.key().as_ref()], bump = book.bump)]
    pub book: Box<Account<'info, BidBook>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Permissionless once the reveal phase is over. Sets one clearing price and pays the advance at sale: the primary
/// fee accrues in the block's escrow for `sweep_fees` (the model developer's share with it) and the rest of the
/// advance goes to the provider's vault. The remaining escrow stays until delivery releases it.
///
/// Clearing cannot be blocked by the provider: proceeds are credited to the provider's own vault, and if its free
/// bond cannot cover the bond the proceeds require, the advance just credited is locked to cover it. Whatever is
/// still short is recorded as `bond_shortfall` instead of failing, so a provider who sees the revealed bids cannot
/// back out of the sale by withdrawing bond.
pub fn handle_clear_auction(ctx: Context<ClearAuction>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    require_live(config, now)?;
    let provider = &mut ctx.accounts.provider;
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Bidding, CuspError::WrongBlockState);
    let t = block.clock(config, now);
    require!(t >= block.reveal_end, CuspError::AuctionNotOver);
    require!(t <= block.reveal_end.saturating_add(block.clear_grace_secs), CuspError::ClearDeadlinePassed);

    let entries = &mut ctx.accounts.book.entries;
    let c = clear_uniform(entries, block.quantity);
    if c.sold == 0 {
        provider.bond_locked = provider.bond_locked.saturating_sub(block.bond_locked);
        block.bond_locked = 0;
        block.state = BlockState::Cancelled;
        provider.blocks_cancelled += 1;
        let key = block.key();
        emit_cpi!(BlockCancelled { block: key });
        return Ok(());
    }
    let mut proceeds = 0u64;
    for e in entries.iter().filter(|e| e.alloc > 0) {
        proceeds = proceeds.checked_add(value_ceil(e.alloc, c.clearing_price)?).ok_or(CuspError::Overflow)?;
    }

    let advance = bps_floor(proceeds, block.advance_bps);
    let fee = bps_ceil(proceeds, block.primary_fee_bps).min(advance);
    let model = &ctx.accounts.model;
    let dev_cut = if model.verified { split_fee(fee, model.dev_share_bps).1 } else { 0 };
    let to_provider = advance - fee;

    let provider_key = block.provider;
    let id = block.block_id.to_le_bytes();
    let bump = [block.bump];
    let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
    let block_info = block.to_account_info();
    let tp = &ctx.accounts.token_program;
    let mint = ctx.accounts.usdc_mint.to_account_info();
    let dec = ctx.accounts.usdc_mint.decimals;
    let escrow = ctx.accounts.escrow.to_account_info();
    credit_provider(tp, escrow, mint, dec, ctx.accounts.bond_vault.to_account_info(), block_info, &[seeds], provider, to_provider)?;

    // Size the bond to the proceeds, drawing on free bond, which now includes the advance just credited.
    let bond_needed = bps_ceil(proceeds, block.bond_bps);
    if bond_needed > block.bond_locked {
        let extra = bond_needed - block.bond_locked;
        let take = extra.min(provider.free_bond());
        provider.bond_locked += take;
        block.bond_locked += take;
        block.bond_shortfall = extra - take;
    } else {
        provider.bond_locked -= block.bond_locked - bond_needed;
        block.bond_locked = bond_needed;
    }

    block.clearing_price = c.clearing_price;
    block.sold = c.sold;
    block.proceeds = proceeds;
    block.advance_paid = advance;
    block.fee_paid = fee;
    block.fees_accrued = block.fees_accrued.checked_add(fee).ok_or(CuspError::Overflow)?;
    block.dev_fees_accrued = block.dev_fees_accrued.checked_add(dev_cut).ok_or(CuspError::Overflow)?;
    block.cleared_at = now;
    block.state = BlockState::Cleared;
    provider.tokens_sold = provider.tokens_sold.checked_add(c.sold).ok_or(CuspError::Overflow)?;
    let ev = AuctionCleared {
        block: block.key(),
        model: model.key(),
        delivery_month: block.delivery_month,
        clearing_price: c.clearing_price,
        sold: c.sold,
        proceeds,
        advance_to_provider: to_provider,
        fee,
        dev_fee: dev_cut,
    };
    emit_cpi!(ev);
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct SettleBid<'info> {
    /// Pays for the bidder's claim account only if it was closed after the commit created it.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(seeds = [BidBook::SEED, block.key().as_ref()], bump = book.bump)]
    pub book: Box<Account<'info, BidBook>>,
    #[account(mut, close = rent_payer, seeds = [Bid::SEED, block.key().as_ref(), bidder.key().as_ref()], bump = bid.bump, has_one = bidder @ CuspError::WrongAccount)]
    pub bid: Box<Account<'info, Bid>>,
    /// CHECK: the bidder recorded on the bid.
    pub bidder: UncheckedAccount<'info>,
    /// CHECK: whoever paid the bid's rent, checked against the bid; receives it back.
    #[account(mut, address = bid.rent_payer @ CuspError::WrongAccount)]
    pub rent_payer: UncheckedAccount<'info>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(mut, constraint = bidder_usdc.mint == usdc_mint.key() && bidder_usdc.owner == bidder.key() @ CuspError::WrongAccount)]
    pub bidder_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = payer, associated_token::mint = claim_mint, associated_token::authority = bidder, associated_token::token_program = token_program)]
    pub bidder_claims: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// Permissionless. Winners receive claim tokens for their allocation and the deposit beyond `allocation x clearing
/// price`; losers, late revealers and bidders on a cancelled block get the whole deposit back.
pub fn handle_settle_bid(ctx: Context<SettleBid>) -> Result<()> {
    require_not_frozen(&ctx.accounts.config, Clock::get()?.unix_timestamp)?;
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Cleared || block.state == BlockState::Cancelled, CuspError::WrongBlockState);
    let bid = &ctx.accounts.bid;
    let alloc = if block.state == BlockState::Cleared && bid.revealed {
        ctx.accounts.book.entries.iter().find(|e| e.bidder == bid.bidder).map(|e| e.alloc).unwrap_or(0)
    } else {
        0
    };
    let paid = value_ceil(alloc, block.clearing_price)?;
    let refund = bid.deposit.checked_sub(paid).ok_or(CuspError::Overflow)?;

    let provider_key = block.provider;
    let id = block.block_id.to_le_bytes();
    let bump = [block.bump];
    let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
    let block_info = block.to_account_info();
    let tp = &ctx.accounts.token_program;
    pay_from_pda(
        tp,
        ctx.accounts.escrow.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.bidder_usdc.to_account_info(),
        block_info.clone(),
        &[seeds],
        refund,
    )?;
    mint_claims(tp, ctx.accounts.claim_mint.to_account_info(), ctx.accounts.bidder_claims.to_account_info(), block_info, &[seeds], alloc)?;
    block.bids_settled += 1;
    let (block_key, bidder) = (block.key(), bid.bidder);
    emit_cpi!(BidSettled { block: block_key, bidder, claims: alloc, paid, refunded: refund });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct CancelBlock<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = block.provider @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut)]
    pub block: Box<Account<'info, Block>>,
}

/// The provider may withdraw a block nobody has bid on. Anyone may cancel a block that was not cleared in time
/// (for example because the provider's bond could not cover the proceeds); bidders then reclaim their deposits.
pub fn handle_cancel_block(ctx: Context<CancelBlock>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    require_not_frozen(config, now)?;
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Bidding, CuspError::WrongBlockState);
    let by_provider = ctx.accounts.signer.key() == block.provider_authority && block.bids_committed == 0;
    let expired = block.clock(config, now) > block.reveal_end.saturating_add(block.clear_grace_secs);
    require!(by_provider || expired, CuspError::CannotCancel);
    let provider = &mut ctx.accounts.provider;
    provider.bond_locked = provider.bond_locked.saturating_sub(block.bond_locked);
    provider.blocks_cancelled += 1;
    block.bond_locked = 0;
    block.state = BlockState::Cancelled;
    let key = block.key();
    emit_cpi!(BlockCancelled { block: key });
    Ok(())
}
