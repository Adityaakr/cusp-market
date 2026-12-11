//! Primary sale: list a block, sealed commit-reveal bids, uniform-price clearing with the advance paid at sale,
//! then per-bid settlement that mints claim tokens and refunds the rest of each deposit.

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{Mint, Token, TokenAccount},
};

use crate::{
    error::CuspError,
    events::{AuctionCleared, BidCommitted, BidRevealed, BidSettled, BlockCancelled, BlockListed},
    instructions::shared::{mint_claims, pay_from_pda, pay_from_user},
    math::{bid_commitment, bps_ceil, bps_floor, clear_uniform, split_fee, value_ceil},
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

#[derive(Accounts)]
#[instruction(block_id: u64)]
pub struct ListBlock<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut)]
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
    let provider = &mut ctx.accounts.provider;
    require!(block_id == provider.next_block_id, CuspError::WrongBlockId);
    require!(p.quantity > 0 && p.reserve_price > 0, CuspError::ZeroAmount);
    require!(now < p.commit_end && p.commit_end < p.reveal_end && p.reveal_end <= p.window_start && p.window_start < p.window_end, CuspError::InvalidSchedule);
    // Lock the bond at the reserve now; clearing tops it up to the share of actual proceeds.
    let bond = bps_ceil(value_ceil(p.quantity, p.reserve_price)?, ctx.accounts.config.bond_bps);
    require!(bond <= provider.free_bond(), CuspError::InsufficientBond);
    provider.bond_locked += bond;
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
    b.state = BlockState::Bidding;
    b.bond_locked = bond;
    b.bump = ctx.bumps.block;
    b.mint_bump = ctx.bumps.claim_mint;
    b.escrow_bump = ctx.bumps.escrow;

    let book = &mut ctx.accounts.book;
    book.block = b.key();
    book.bump = ctx.bumps.book;

    ctx.accounts.model.blocks += 1;
    ctx.accounts.config.blocks += 1;
    emit!(BlockListed {
        block: b.key(),
        provider: b.provider,
        model: b.model,
        quantity: b.quantity,
        reserve_price: b.reserve_price,
        delivery_month: b.delivery_month,
        window_end: b.window_end
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CommitBid<'info> {
    #[account(mut)]
    pub bidder: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(init, payer = bidder, space = 8 + Bid::INIT_SPACE, seeds = [Bid::SEED, block.key().as_ref(), bidder.key().as_ref()], bump)]
    pub bid: Box<Account<'info, Bid>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = bidder)]
    pub bidder_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Commit phase: publish `sha256("CUSP-BID-V1" || block || bidder || price || qty || salt)` and deposit USDC. The
/// deposit must cover the revealed bid; depositing more hides the bid's size.
pub fn handle_commit_bid(ctx: Context<CommitBid>, commitment: [u8; 32], deposit: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Bidding, CuspError::WrongBlockState);
    require!(now < block.commit_end, CuspError::CommitClosed);
    require!(deposit > 0, CuspError::ZeroAmount);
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
    bid.commitment = commitment;
    bid.deposit = deposit;
    bid.committed_at = now;
    bid.bump = ctx.bumps.bid;
    emit!(BidCommitted { block: bid.block, bidder: bid.bidder, deposit });
    Ok(())
}

#[derive(Accounts)]
pub struct RevealBid<'info> {
    pub bidder: Signer<'info>,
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
    let block = &mut ctx.accounts.block;
    let bid = &mut ctx.accounts.bid;
    require!(block.state == BlockState::Bidding, CuspError::WrongBlockState);
    require!(now >= block.commit_end, CuspError::RevealNotOpen);
    require!(now < block.reveal_end, CuspError::RevealClosed);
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
    emit!(BidRevealed { block: block.key(), bidder: bid.bidder, price, qty });
    Ok(())
}

#[derive(Accounts)]
pub struct ClearAuction<'info> {
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount, has_one = treasury @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = block.provider @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut, address = block.model @ CuspError::WrongAccount)]
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, seeds = [BidBook::SEED, block.key().as_ref()], bump = book.bump)]
    pub book: Box<Account<'info, BidBook>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub treasury: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = provider_usdc.mint == usdc_mint.key() && provider_usdc.owner == block.provider_authority @ CuspError::WrongAccount)]
    pub provider_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = developer_usdc.mint == usdc_mint.key() && developer_usdc.owner == model.developer @ CuspError::WrongAccount)]
    pub developer_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Permissionless once the reveal phase is over. Sets one clearing price, sizes the bond to the proceeds and pays
/// the advance at sale: the primary fee (split with the model's developer) and the rest of the advance to the
/// provider. The remaining 70% stays in escrow until delivery receipts release it.
pub fn handle_clear_auction(ctx: Context<ClearAuction>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &mut ctx.accounts.config;
    let provider = &mut ctx.accounts.provider;
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Bidding, CuspError::WrongBlockState);
    require!(now >= block.reveal_end, CuspError::AuctionNotOver);
    require!(now <= block.reveal_end.saturating_add(config.clear_grace_secs), CuspError::ClearDeadlinePassed);

    let entries = &mut ctx.accounts.book.entries;
    let c = clear_uniform(entries, block.quantity);
    if c.sold == 0 {
        provider.bond_locked -= block.bond_locked;
        block.bond_locked = 0;
        block.state = BlockState::Cancelled;
        provider.blocks_cancelled += 1;
        emit!(BlockCancelled { block: block.key() });
        return Ok(());
    }
    let mut proceeds = 0u64;
    for e in entries.iter().filter(|e| e.alloc > 0) {
        proceeds = proceeds.checked_add(value_ceil(e.alloc, c.clearing_price)?).ok_or(CuspError::Overflow)?;
    }
    let bond_needed = bps_ceil(proceeds, config.bond_bps);
    if bond_needed > block.bond_locked {
        let extra = bond_needed - block.bond_locked;
        require!(extra <= provider.free_bond(), CuspError::InsufficientBond);
        provider.bond_locked += extra;
    } else {
        provider.bond_locked -= block.bond_locked - bond_needed;
    }
    block.bond_locked = bond_needed;

    let advance = bps_floor(proceeds, config.advance_bps);
    let fee = bps_ceil(proceeds, config.primary_fee_bps).min(advance);
    let (treasury_cut, dev_cut) = split_fee(fee, ctx.accounts.model.dev_share_bps);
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
    pay_from_pda(tp, escrow.clone(), mint.clone(), dec, ctx.accounts.treasury.to_account_info(), block_info.clone(), &[seeds], treasury_cut)?;
    pay_from_pda(tp, escrow.clone(), mint.clone(), dec, ctx.accounts.developer_usdc.to_account_info(), block_info.clone(), &[seeds], dev_cut)?;
    pay_from_pda(tp, escrow, mint, dec, ctx.accounts.provider_usdc.to_account_info(), block_info, &[seeds], to_provider)?;

    block.clearing_price = c.clearing_price;
    block.sold = c.sold;
    block.proceeds = proceeds;
    block.advance_paid = advance;
    block.fee_paid = fee;
    block.cleared_at = now;
    block.state = BlockState::Cleared;
    provider.tokens_sold += c.sold;
    let model = &mut ctx.accounts.model;
    model.tokens_sold += c.sold;
    model.dev_earned += dev_cut;
    config.fees_collected += fee;
    config.dev_fees_paid += dev_cut;
    emit!(AuctionCleared {
        block: block.key(),
        model: model.key(),
        delivery_month: block.delivery_month,
        clearing_price: c.clearing_price,
        sold: c.sold,
        proceeds,
        advance_to_provider: to_provider,
        fee,
        dev_fee: dev_cut
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SettleBid<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(seeds = [BidBook::SEED, block.key().as_ref()], bump = book.bump)]
    pub book: Box<Account<'info, BidBook>>,
    #[account(mut, close = bidder, seeds = [Bid::SEED, block.key().as_ref(), bidder.key().as_ref()], bump = bid.bump, has_one = bidder @ CuspError::WrongAccount)]
    pub bid: Box<Account<'info, Bid>>,
    /// CHECK: the bidder recorded on the bid; receives the bid account's rent.
    #[account(mut)]
    pub bidder: UncheckedAccount<'info>,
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
    emit!(BidSettled { block: block.key(), bidder: bid.bidder, claims: alloc, paid, refunded: refund });
    Ok(())
}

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
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Bidding, CuspError::WrongBlockState);
    let by_provider = ctx.accounts.signer.key() == block.provider_authority && block.bids_committed == 0;
    let expired = now > block.reveal_end.saturating_add(ctx.accounts.config.clear_grace_secs);
    require!(by_provider || expired, CuspError::CannotCancel);
    let provider = &mut ctx.accounts.provider;
    provider.bond_locked -= block.bond_locked;
    provider.blocks_cancelled += 1;
    block.bond_locked = 0;
    block.state = BlockState::Cancelled;
    emit!(BlockCancelled { block: block.key() });
    Ok(())
}
