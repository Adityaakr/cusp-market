//! Redemption through payment channels. A buyer locks claim tokens in a channel and its agent signs cumulative
//! vouchers off chain as the gateway meters usage. Settling a voucher burns that many claims, records delivery and
//! releases escrow to the provider. Vouchers are settled in batches by anyone, usually the gateway.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{ChannelClosed, ChannelOpened, VoucherSettled},
    instructions::shared::{burn_from_pda, close_pda_token_account, pay_from_pda, pay_from_user},
    math::{release_target, score_bps},
    state::*,
    voucher::{verify_prior_ed25519, voucher_message},
};

#[derive(Accounts)]
pub struct OpenChannel<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(init, payer = owner, space = 8 + Channel::INIT_SPACE, seeds = [Channel::SEED, block.key().as_ref(), owner.key().as_ref()], bump)]
    pub channel: Box<Account<'info, Channel>>,
    #[account(init, payer = owner, seeds = [Channel::VAULT_SEED, channel.key().as_ref()], bump, token::mint = claim_mint, token::authority = channel, token::token_program = token_program)]
    pub channel_vault: Box<Account<'info, TokenAccount>>,
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = claim_mint, token::authority = owner)]
    pub owner_claims: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Lock `amount` claim tokens for redemption. `signer` is the key that will sign vouchers, for example a session
/// key held by the buyer's agent; it never controls the tokens themselves.
pub fn handle_open_channel(ctx: Context<OpenChannel>, amount: u64, signer: Pubkey) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let block = &ctx.accounts.block;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(now < block.window_end, CuspError::WindowClosed);
    require!(amount > 0, CuspError::ZeroAmount);
    pay_from_user(
        &ctx.accounts.token_program,
        ctx.accounts.owner_claims.to_account_info(),
        ctx.accounts.claim_mint.to_account_info(),
        ctx.accounts.claim_mint.decimals,
        ctx.accounts.channel_vault.to_account_info(),
        ctx.accounts.owner.to_account_info(),
        amount,
    )?;
    let c = &mut ctx.accounts.channel;
    c.block = block.key();
    c.owner = ctx.accounts.owner.key();
    c.signer = signer;
    c.vault = ctx.accounts.channel_vault.key();
    c.deposited = amount;
    c.opened_at = now;
    c.bump = ctx.bumps.channel;
    c.vault_bump = ctx.bumps.channel_vault;
    emit!(ChannelOpened { channel: c.key(), block: c.block, owner: c.owner, signer, deposited: amount });
    Ok(())
}

#[derive(Accounts)]
pub struct FundChannel<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, seeds = [Channel::SEED, block.key().as_ref(), owner.key().as_ref()], bump = channel.bump, has_one = owner @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
    #[account(mut, address = channel.vault @ CuspError::WrongAccount)]
    pub channel_vault: Box<Account<'info, TokenAccount>>,
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = claim_mint, token::authority = owner)]
    pub owner_claims: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_fund_channel(ctx: Context<FundChannel>, amount: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(ctx.accounts.block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(now < ctx.accounts.block.window_end, CuspError::WindowClosed);
    require!(amount > 0, CuspError::ZeroAmount);
    require!(ctx.accounts.channel.close_requested_at == 0, CuspError::ChannelClosing);
    pay_from_user(
        &ctx.accounts.token_program,
        ctx.accounts.owner_claims.to_account_info(),
        ctx.accounts.claim_mint.to_account_info(),
        ctx.accounts.claim_mint.decimals,
        ctx.accounts.channel_vault.to_account_info(),
        ctx.accounts.owner.to_account_info(),
        amount,
    )?;
    let c = &mut ctx.accounts.channel;
    c.deposited = c.deposited.checked_add(amount).ok_or(CuspError::Overflow)?;
    Ok(())
}

#[derive(Accounts)]
pub struct SettleChannel<'info> {
    pub relayer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = block.provider @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut, address = block.model @ CuspError::WrongAccount)]
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, has_one = block @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
    #[account(mut, address = channel.vault @ CuspError::WrongAccount)]
    pub channel_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = provider_usdc.mint == usdc_mint.key() && provider_usdc.owner == block.provider_authority @ CuspError::WrongAccount)]
    pub provider_usdc: Box<Account<'info, TokenAccount>>,
    /// CHECK: the instructions sysvar, read to find the voucher's ed25519 verification.
    #[account(address = solana_sdk_ids::sysvar::instructions::ID @ CuspError::WrongAccount)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Settle the buyer's latest voucher. Must directly follow an ed25519 precompile instruction over
/// `voucher_message(channel, cumulative)` signed by the channel signer. A voucher that is not newer than the last
/// settled one fails, so the same usage cannot be redeemed twice.
pub fn handle_settle_channel(ctx: Context<SettleChannel>, cumulative: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let block = &mut ctx.accounts.block;
    let channel = &mut ctx.accounts.channel;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(now >= block.window_start, CuspError::WindowNotOpen);
    require!(now <= block.window_end.saturating_add(ctx.accounts.config.settle_grace_secs), CuspError::GraceOver);
    require!(cumulative > channel.settled, CuspError::VoucherNotNewer);
    require!(cumulative <= channel.deposited.saturating_sub(channel.missed), CuspError::VoucherExceedsDeposit);
    verify_prior_ed25519(&ctx.accounts.instructions.to_account_info(), &channel.signer, &voucher_message(&channel.key(), cumulative))?;

    let amount = cumulative - channel.settled;
    let block_key = block.key();
    let owner = channel.owner;
    let cbump = [channel.bump];
    let cseeds: &[&[u8]] = &[Channel::SEED, block_key.as_ref(), owner.as_ref(), &cbump];
    burn_from_pda(&ctx.accounts.token_program, ctx.accounts.claim_mint.to_account_info(), ctx.accounts.channel_vault.to_account_info(), channel.to_account_info(), &[cseeds], amount)?;
    channel.settled = cumulative;

    block.delivered += amount;
    let target = release_target(block.delivered, block.clearing_price, block.advance_paid, block.escrow_total())?;
    let release = target.saturating_sub(block.escrow_released);
    if release > 0 {
        let provider_key = block.provider;
        let id = block.block_id.to_le_bytes();
        let bump = [block.bump];
        let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
        pay_from_pda(
            &ctx.accounts.token_program,
            ctx.accounts.escrow.to_account_info(),
            ctx.accounts.usdc_mint.to_account_info(),
            ctx.accounts.usdc_mint.decimals,
            ctx.accounts.provider_usdc.to_account_info(),
            block.to_account_info(),
            &[seeds],
            release,
        )?;
        block.escrow_released += release;
    }

    let p = &mut ctx.accounts.provider;
    p.tokens_delivered += amount;
    p.vouchers_settled += 1;
    p.score_bps = score_bps(p);
    ctx.accounts.model.tokens_delivered += amount;
    emit!(VoucherSettled { channel: channel.key(), block: block_key, cumulative, delivered: amount, escrow_released: release });
    Ok(())
}

#[derive(Accounts)]
pub struct RequestCloseChannel<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
}

/// Starts the dispute period: the provider has `channel_dispute_secs` to settle its latest voucher.
pub fn handle_request_close_channel(ctx: Context<RequestCloseChannel>) -> Result<()> {
    let c = &mut ctx.accounts.channel;
    require!(c.close_requested_at == 0, CuspError::ChannelClosing);
    c.close_requested_at = Clock::get()?.unix_timestamp;
    Ok(())
}

#[derive(Accounts)]
pub struct CloseChannel<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, close = owner, seeds = [Channel::SEED, block.key().as_ref(), owner.key().as_ref()], bump = channel.bump, has_one = owner @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
    #[account(mut, address = channel.vault @ CuspError::WrongAccount)]
    pub channel_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = claim_mint, token::authority = owner)]
    pub owner_claims: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// After the dispute period, or once the block is settled. Before settlement unserved claims go back to the owner,
/// who can resell them or open a new channel; after settlement they have expired and are burned.
pub fn handle_close_channel(ctx: Context<CloseChannel>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let block = &ctx.accounts.block;
    let channel = &ctx.accounts.channel;
    let finished = matches!(block.state, BlockState::Settled | BlockState::Cancelled);
    let dispute_over = channel.close_requested_at > 0 && now >= channel.close_requested_at.saturating_add(ctx.accounts.config.channel_dispute_secs);
    require!(finished || dispute_over, CuspError::ChannelNotClosable);
    require!(channel.missed == 0 || channel.refund_paid, CuspError::RefundPending);

    let block_key = block.key();
    let owner = channel.owner;
    let cbump = [channel.bump];
    let cseeds: &[&[u8]] = &[Channel::SEED, block_key.as_ref(), owner.as_ref(), &cbump];
    let held = ctx.accounts.channel_vault.amount;
    let tp = &ctx.accounts.token_program;
    let channel_info = channel.to_account_info();
    // Missed tokens were converted into a refund; burn them either way.
    let missed_held = channel.missed.min(held);
    let (returned, burned) = if block.state == BlockState::Settled { (0, held) } else { (held - missed_held, missed_held) };
    burn_from_pda(tp, ctx.accounts.claim_mint.to_account_info(), ctx.accounts.channel_vault.to_account_info(), channel_info.clone(), &[cseeds], burned)?;
    pay_from_pda(
        tp,
        ctx.accounts.channel_vault.to_account_info(),
        ctx.accounts.claim_mint.to_account_info(),
        ctx.accounts.claim_mint.decimals,
        ctx.accounts.owner_claims.to_account_info(),
        channel_info.clone(),
        &[cseeds],
        returned,
    )?;
    close_pda_token_account(tp, ctx.accounts.channel_vault.to_account_info(), ctx.accounts.owner.to_account_info(), channel_info, &[cseeds])?;
    emit!(ChannelClosed { channel: channel.key(), returned, burned });
    Ok(())
}
