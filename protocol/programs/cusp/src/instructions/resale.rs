//! Resale board: holders list unused claims at a fixed price until the delivery window closes. The seller pays a
//! resale fee, shared with the model's developer; it accrues in the block's escrow for `sweep_fees`, so fills never
//! write the shared config, model or treasury accounts. Every fill is a point on the CUSP Curve.

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{Mint, Token, TokenAccount},
};

use crate::{
    error::CuspError,
    events::{ResaleFilled, ResaleListed},
    instructions::shared::{burn_from_pda, close_pda_token_account, pay_from_pda, pay_from_user, require_live, require_not_frozen},
    math::{bps_ceil, split_fee, value_ceil},
    state::*,
};

#[event_cpi]
#[derive(Accounts)]
#[instruction(listing_id: u64)]
pub struct ListResale<'info> {
    /// Pays the listing's and the vault's rent and gets it back on cancel: the seller, or a sponsoring app.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub seller: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(init, payer = payer, space = 8 + Listing::INIT_SPACE, seeds = [Listing::SEED, block.key().as_ref(), seller.key().as_ref(), &listing_id.to_le_bytes()], bump)]
    pub listing: Box<Account<'info, Listing>>,
    #[account(init, payer = payer, seeds = [Listing::VAULT_SEED, listing.key().as_ref()], bump, token::mint = claim_mint, token::authority = listing, token::token_program = token_program)]
    pub listing_vault: Box<Account<'info, TokenAccount>>,
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = claim_mint, token::authority = seller)]
    pub seller_claims: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handle_list_resale(ctx: Context<ListResale>, listing_id: u64, qty: u64, price: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    require_live(config, now)?;
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(block.clock(config, now) < block.window_end, CuspError::WindowClosed);
    require!(qty > 0 && price > 0, CuspError::ZeroAmount);
    block.open_listings += 1;
    let block_key = block.key();
    pay_from_user(
        &ctx.accounts.token_program,
        ctx.accounts.seller_claims.to_account_info(),
        ctx.accounts.claim_mint.to_account_info(),
        ctx.accounts.claim_mint.decimals,
        ctx.accounts.listing_vault.to_account_info(),
        ctx.accounts.seller.to_account_info(),
        qty,
    )?;
    let l = &mut ctx.accounts.listing;
    l.block = block_key;
    l.seller = ctx.accounts.seller.key();
    l.rent_payer = ctx.accounts.payer.key();
    l.listing_id = listing_id;
    l.vault = ctx.accounts.listing_vault.key();
    l.price = price;
    l.remaining = qty;
    l.listed_at = now;
    l.bump = ctx.bumps.listing;
    l.vault_bump = ctx.bumps.listing_vault;
    let ev = ResaleListed { listing: l.key(), block: l.block, seller: l.seller, qty, price };
    emit_cpi!(ev);
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct BuyResale<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, has_one = claim_mint @ CuspError::WrongAccount, has_one = escrow @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    /// Read only: prices the developer's cut of the fee.
    #[account(address = block.model @ CuspError::WrongAccount)]
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(mut, has_one = block @ CuspError::WrongAccount)]
    pub listing: Box<Account<'info, Listing>>,
    #[account(mut, address = listing.vault @ CuspError::WrongAccount)]
    pub listing_vault: Box<Account<'info, TokenAccount>>,
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(init_if_needed, payer = buyer, associated_token::mint = claim_mint, associated_token::authority = buyer, associated_token::token_program = token_program)]
    pub buyer_claims: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = buyer)]
    pub buyer_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = seller_usdc.mint == usdc_mint.key() && seller_usdc.owner == listing.seller @ CuspError::WrongAccount)]
    pub seller_usdc: Box<Account<'info, TokenAccount>>,
    /// The block's escrow, where the fee accrues until `sweep_fees`.
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// Buy `qty` tokens from a listing at its price. The buyer pays `qty x price`; the seller receives that minus the
/// resale fee.
pub fn handle_buy_resale(ctx: Context<BuyResale>, qty: u64, max_price: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    require_live(config, now)?;
    let block = &mut ctx.accounts.block;
    let listing = &mut ctx.accounts.listing;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(block.clock(config, now) < block.window_end, CuspError::WindowClosed);
    require!(qty > 0, CuspError::ZeroAmount);
    require!(qty <= listing.remaining, CuspError::ListingTooSmall);
    require!(listing.price <= max_price, CuspError::PriceAboveLimit);

    let cost = value_ceil(qty, listing.price)?;
    let fee = bps_ceil(cost, block.resale_fee_bps).min(cost);
    let dev_cut = if ctx.accounts.model.verified { split_fee(fee, ctx.accounts.model.dev_share_bps).1 } else { 0 };
    let tp = &ctx.accounts.token_program;
    let usdc = ctx.accounts.usdc_mint.to_account_info();
    let dec = ctx.accounts.usdc_mint.decimals;
    let buyer_usdc = ctx.accounts.buyer_usdc.to_account_info();
    let buyer = ctx.accounts.buyer.to_account_info();
    pay_from_user(tp, buyer_usdc.clone(), usdc.clone(), dec, ctx.accounts.seller_usdc.to_account_info(), buyer.clone(), cost - fee)?;
    pay_from_user(tp, buyer_usdc, usdc, dec, ctx.accounts.escrow.to_account_info(), buyer, fee)?;

    let block_key = block.key();
    let seller = listing.seller;
    let id = listing.listing_id.to_le_bytes();
    let bump = [listing.bump];
    let seeds: &[&[u8]] = &[Listing::SEED, block_key.as_ref(), seller.as_ref(), &id, &bump];
    pay_from_pda(
        tp,
        ctx.accounts.listing_vault.to_account_info(),
        ctx.accounts.claim_mint.to_account_info(),
        ctx.accounts.claim_mint.decimals,
        ctx.accounts.buyer_claims.to_account_info(),
        listing.to_account_info(),
        &[seeds],
        qty,
    )?;
    listing.remaining -= qty;
    listing.sold += qty;
    block.resale_volume = block.resale_volume.checked_add(qty).ok_or(CuspError::Overflow)?;
    block.resale_usdc = block.resale_usdc.checked_add(cost).ok_or(CuspError::Overflow)?;
    block.last_resale_price = listing.price;
    let o = || error!(CuspError::Overflow);
    block.fees_accrued = block.fees_accrued.checked_add(fee).ok_or_else(o)?;
    block.dev_fees_accrued = block.dev_fees_accrued.checked_add(dev_cut).ok_or_else(o)?;
    let ev = ResaleFilled { listing: listing.key(), block: block_key, buyer: ctx.accounts.buyer.key(), seller, qty, price: listing.price, cost, fee, dev_fee: dev_cut };
    emit_cpi!(ev);
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct CancelResale<'info> {
    /// The seller, or anyone once the block is settled (cleanup; rent goes to the rent payer).
    pub closer: Signer<'info>,
    /// CHECK: the listing's seller, checked against the listing.
    #[account(address = listing.seller @ CuspError::WrongAccount)]
    pub seller: UncheckedAccount<'info>,
    /// CHECK: whoever paid the listing's rent, checked against the listing; receives it back.
    #[account(mut, address = listing.rent_payer @ CuspError::WrongAccount)]
    pub rent_payer: UncheckedAccount<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, close = rent_payer, has_one = block @ CuspError::WrongAccount)]
    pub listing: Box<Account<'info, Listing>>,
    #[account(mut, address = listing.vault @ CuspError::WrongAccount)]
    pub listing_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub claim_mint: Box<Account<'info, Mint>>,
    /// Needed when claims go back to the seller: before the block settles, or after it while part of the expired
    /// escrow is waiting to be redeemed.
    #[account(mut, token::mint = claim_mint, token::authority = seller)]
    pub seller_claims: Option<Box<Account<'info, TokenAccount>>>,
    pub token_program: Program<'info, Token>,
}

/// Return whatever is left on the listing to the seller and close it. Before settlement only the seller can do this,
/// at any time. Once the block is settled the claims have expired: anyone can close the listing; the claims go back
/// to the seller while the block holds withheld expired escrow for them, and are burned otherwise.
pub fn handle_cancel_resale(ctx: Context<CancelResale>) -> Result<()> {
    require_not_frozen(&ctx.accounts.config, Clock::get()?.unix_timestamp)?;
    let listing = &ctx.accounts.listing;
    let block = &mut ctx.accounts.block;
    let settled = block.state == BlockState::Settled;
    let burn = settled && block.expiry_unredeemed() == 0;
    require!(settled || ctx.accounts.closer.key() == listing.seller, CuspError::WrongAccount);
    let block_key = block.key();
    let seller = listing.seller;
    let id = listing.listing_id.to_le_bytes();
    let bump = [listing.bump];
    let seeds: &[&[u8]] = &[Listing::SEED, block_key.as_ref(), seller.as_ref(), &id, &bump];
    let tp = &ctx.accounts.token_program;
    let held = ctx.accounts.listing_vault.amount;
    if burn {
        burn_from_pda(tp, ctx.accounts.claim_mint.to_account_info(), ctx.accounts.listing_vault.to_account_info(), listing.to_account_info(), &[seeds], held)?;
    } else if held > 0 {
        let to = ctx.accounts.seller_claims.as_ref().ok_or_else(|| error!(CuspError::WrongAccount))?;
        pay_from_pda(
            tp,
            ctx.accounts.listing_vault.to_account_info(),
            ctx.accounts.claim_mint.to_account_info(),
            ctx.accounts.claim_mint.decimals,
            to.to_account_info(),
            listing.to_account_info(),
            &[seeds],
            held,
        )?;
    }
    close_pda_token_account(tp, ctx.accounts.listing_vault.to_account_info(), ctx.accounts.rent_payer.to_account_info(), listing.to_account_info(), &[seeds])?;
    block.open_listings = block.open_listings.saturating_sub(1);
    Ok(())
}
