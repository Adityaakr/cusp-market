//! Redemption through payment channels. A buyer locks claim tokens in a channel and its agent signs cumulative
//! vouchers off chain as the gateway meters usage. Settling a voucher burns that many claims, records delivery and
//! releases escrow to the provider. Anyone can settle, usually the gateway, one voucher at a time
//! (`settle_channel`) or many vouchers of one block in one transaction (`settle_batch`).
//!
//! The owner controls its voucher key: it can replace or revoke it at once, cap how much settles per hour, and give
//! the key an expiry. A channel whose key a service holds for the buyer (`SignerMode::Managed`) settles through a
//! lock: escrow moves only `MANAGED_LOCK_SECS` after the voucher was accepted, and the guardian can cancel it in that
//! time if the service's key is compromised.

use anchor_lang::{prelude::*, AccountsExit};
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{
        BatchEntry, BatchOutcome, BatchSettled, ChannelClosed, ChannelFunded, ChannelOpened, CloseRequested, EscrowReleased, SettlementCancelled,
        SettlementQueued, SignerChanged, SkipReason, VoucherSettled, VoucherSkipped,
    },
    instructions::shared::{burn_from_pda, close_pda_token_account, credit_provider, pay_from_pda, pay_from_user, require_live, require_not_frozen},
    math::{release_target, score_bps},
    state::*,
    voucher::{voucher_message, SignedVouchers, VOUCHER_LEN},
};

/// Most vouchers one `settle_batch` takes. About 14 fit a 4 KB transaction; the cap leaves room for that format.
pub const MAX_BATCH: usize = 16;

#[event_cpi]
#[derive(Accounts)]
pub struct OpenChannel<'info> {
    /// Pays the channel's and the vault's rent and gets it back when the channel closes: the owner, or an app that
    /// sponsors its users' accounts.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub owner: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(init, payer = payer, space = 8 + Channel::INIT_SPACE, seeds = [Channel::SEED, block.key().as_ref(), owner.key().as_ref()], bump)]
    pub channel: Box<Account<'info, Channel>>,
    #[account(init, payer = payer, seeds = [Channel::VAULT_SEED, channel.key().as_ref()], bump, token::mint = claim_mint, token::authority = channel, token::token_program = token_program)]
    pub channel_vault: Box<Account<'info, TokenAccount>>,
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = claim_mint, token::authority = owner)]
    pub owner_claims: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Lock `amount` claim tokens for redemption. `signer` is the key that will sign vouchers, for example a session
/// key held by the buyer's agent; it never controls the tokens themselves. `policy` sets its mode and limits.
pub fn handle_open_channel(ctx: Context<OpenChannel>, amount: u64, signer: Pubkey, policy: SignerPolicy) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    require_live(config, now)?;
    let block = &mut ctx.accounts.block;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(block.clock(config, now) < block.window_end, CuspError::WindowClosed);
    require!(amount > 0, CuspError::ZeroAmount);
    block.open_channels += 1;
    let block_key = block.key();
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
    c.block = block_key;
    c.owner = ctx.accounts.owner.key();
    c.rent_payer = ctx.accounts.payer.key();
    c.signer = signer;
    c.policy = policy;
    c.vault = ctx.accounts.channel_vault.key();
    c.deposited = amount;
    c.opened_at = now;
    c.bump = ctx.bumps.channel;
    c.vault_bump = ctx.bumps.channel_vault;
    let (key, owner) = (c.key(), c.owner);
    emit_cpi!(ChannelOpened { channel: key, block: block_key, owner, signer, deposited: amount });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct FundChannel<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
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
    let config = &ctx.accounts.config;
    require_live(config, now)?;
    require!(ctx.accounts.block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(ctx.accounts.block.clock(config, now) < ctx.accounts.block.window_end, CuspError::WindowClosed);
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
    let (key, deposited) = (c.key(), c.deposited);
    emit_cpi!(ChannelFunded { channel: key, amount, deposited });
    Ok(())
}

/// What admitting one voucher does to its channel. Tokens are burned by the caller.
struct Admitted {
    /// Tokens of a matured managed settlement applied first.
    matured: u64,
    /// Tokens settled now (self-custody), burned and counted as delivered.
    settled: u64,
    /// Managed: the voucher was queued and unlocks at this time.
    queued_until: Option<i64>,
}

/// Admission rules for one voucher, shared by `settle_channel` (which turns a skip into an error) and
/// `settle_batch` (which skips the entry). Mutates the channel and the block's pending count only on admission.
#[allow(clippy::too_many_arguments)]
fn admit(config: &Config, block: &mut Block, ch: &mut Channel, signed_by: &[u8], cumulative: u64, expires_at: i64, now: i64) -> std::result::Result<Admitted, SkipReason> {
    let closing = ch.close_requested_at != 0;
    if config.is_paused(now) && !closing {
        return Err(SkipReason::Paused);
    }
    if ch.signer == Pubkey::default() {
        return Err(SkipReason::SignerRevoked);
    }
    if signed_by != ch.signer.as_ref() {
        return Err(SkipReason::WrongSigner);
    }
    if expires_at != 0 && now > expires_at {
        return Err(SkipReason::Expired);
    }
    let key_expiry = ch.policy.signer_expires_at;
    if key_expiry != 0 && (expires_at == 0 || expires_at > key_expiry) {
        return Err(SkipReason::OutlivesSigner);
    }
    let mut matured = 0;
    if ch.has_pending() {
        if now < ch.pending_since.saturating_add(MANAGED_LOCK_SECS) {
            return Err(SkipReason::SettlementPending);
        }
        matured = ch.pending_cumulative - ch.settled;
    }
    let committed = ch.committed();
    if cumulative <= committed {
        return Err(SkipReason::NotNewer);
    }
    if cumulative > ch.deposited.saturating_sub(ch.missed) {
        return Err(SkipReason::ExceedsDeposit);
    }
    let amount = cumulative - committed;
    let window_fresh = now >= ch.rate_window_start.saturating_add(RATE_WINDOW_SECS);
    let in_window = if window_fresh { 0 } else { ch.rate_window_settled };
    let cap = ch.policy.max_settle_per_hour;
    if cap > 0 && in_window.saturating_add(amount) > cap {
        return Err(SkipReason::RateLimited);
    }

    // Admitted: apply.
    if window_fresh {
        ch.rate_window_start = now;
    }
    ch.rate_window_settled = in_window + amount;
    if matured > 0 {
        ch.settled = ch.pending_cumulative;
        block.pending_settlements = block.pending_settlements.saturating_sub(1);
    }
    if ch.policy.mode == SignerMode::Managed {
        ch.pending_cumulative = cumulative;
        ch.pending_since = now;
        block.pending_settlements += 1;
        Ok(Admitted { matured, settled: 0, queued_until: Some(now + MANAGED_LOCK_SECS) })
    } else {
        ch.settled = cumulative;
        Ok(Admitted { matured, settled: amount, queued_until: None })
    }
}

fn skip_error(r: SkipReason) -> Error {
    match r {
        SkipReason::ChannelClosed => error!(CuspError::WrongAccount),
        SkipReason::NotNewer => error!(CuspError::VoucherNotNewer),
        SkipReason::ExceedsDeposit => error!(CuspError::VoucherExceedsDeposit),
        SkipReason::Expired => error!(CuspError::VoucherExpired),
        SkipReason::SignerRevoked => error!(CuspError::SignerRevoked),
        SkipReason::WrongSigner => error!(CuspError::WrongVoucherSigner),
        SkipReason::OutlivesSigner => error!(CuspError::VoucherOutlivesSigner),
        SkipReason::RateLimited => error!(CuspError::RateLimited),
        SkipReason::SettlementPending => error!(CuspError::SettlementPending),
        SkipReason::Paused => error!(CuspError::Paused),
    }
}

/// Block-level checks before any voucher of the block settles.
fn check_settle_window(config: &Config, block: &Block, now: i64) -> Result<()> {
    require_not_frozen(config, now)?;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    let t = block.clock(config, now);
    require!(t >= block.window_start, CuspError::WindowNotOpen);
    require!(t <= block.window_end.saturating_add(block.settle_grace_secs), CuspError::GraceOver);
    Ok(())
}

/// After `delivered` more tokens were burned: count them and release the escrow they unlock to the provider.
#[allow(clippy::too_many_arguments)]
fn record_delivery<'info>(
    token_program: &Program<'info, Token>,
    escrow: AccountInfo<'info>,
    usdc_mint: &Account<'info, Mint>,
    bond_vault: AccountInfo<'info>,
    block: &mut Account<'info, Block>,
    provider: &mut Provider,
    delivered: u64,
    vouchers: u64,
) -> Result<u64> {
    block.delivered = block.delivered.checked_add(delivered).ok_or(CuspError::Overflow)?;
    let target = release_target(block.delivered, block.clearing_price, block.advance_paid, block.escrow_total())?;
    let release = target.saturating_sub(block.escrow_released);
    if release > 0 {
        let provider_key = block.provider;
        let id = block.block_id.to_le_bytes();
        let bump = [block.bump];
        let seeds: &[&[u8]] = &[Block::SEED, provider_key.as_ref(), &id, &bump];
        credit_provider(token_program, escrow, usdc_mint.to_account_info(), usdc_mint.decimals, bond_vault, block.to_account_info(), &[seeds], provider, release)?;
        block.escrow_released += release;
    }
    provider.tokens_delivered = provider.tokens_delivered.checked_add(delivered).ok_or(CuspError::Overflow)?;
    provider.vouchers_settled += vouchers;
    provider.score_bps = score_bps(provider);
    Ok(release)
}

#[event_cpi]
#[derive(Accounts)]
pub struct SettleChannel<'info> {
    pub relayer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = block.provider @ CuspError::WrongAccount, has_one = bond_vault @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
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
    /// CHECK: the instructions sysvar, read to find the voucher's ed25519 verification.
    #[account(address = solana_sdk_ids::sysvar::instructions::ID @ CuspError::WrongAccount)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Settle the buyer's latest voucher. Must directly follow an ed25519 precompile instruction over
/// `voucher_message(channel, cumulative, expires_at)` signed by the channel signer. A voucher that is not newer than
/// the last settled one fails, so the same usage cannot be redeemed twice. While the protocol is paused this works
/// only for channels with a close pending, so a pause can never let a buyer close out of usage it was served.
pub fn handle_settle_channel(ctx: Context<SettleChannel>, cumulative: u64, expires_at: i64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    check_settle_window(&ctx.accounts.config, &ctx.accounts.block, now)?;
    let channel_key = ctx.accounts.channel.key();
    let signed = SignedVouchers::load(&ctx.accounts.instructions.to_account_info(), 1)?;
    let (pk, msg) = signed.entry(0)?;
    require!(msg == voucher_message(&channel_key, cumulative, expires_at), CuspError::WrongVoucherMessage);
    let a = admit(&ctx.accounts.config, &mut ctx.accounts.block, &mut ctx.accounts.channel, pk, cumulative, expires_at, now).map_err(skip_error)?;

    let block_key = ctx.accounts.block.key();
    let burn = a.matured + a.settled;
    let channel = &ctx.accounts.channel;
    let owner = channel.owner;
    let cbump = [channel.bump];
    let cseeds: &[&[u8]] = &[Channel::SEED, block_key.as_ref(), owner.as_ref(), &cbump];
    burn_from_pda(&ctx.accounts.token_program, ctx.accounts.claim_mint.to_account_info(), ctx.accounts.channel_vault.to_account_info(), channel.to_account_info(), &[cseeds], burn)?;
    let release = record_delivery(
        &ctx.accounts.token_program,
        ctx.accounts.escrow.to_account_info(),
        &ctx.accounts.usdc_mint,
        ctx.accounts.bond_vault.to_account_info(),
        &mut ctx.accounts.block,
        &mut ctx.accounts.provider,
        burn,
        (burn > 0) as u64,
    )?;
    match a.queued_until {
        Some(unlocks_at) => emit_cpi!(SettlementQueued { channel: channel_key, block: block_key, cumulative, unlocks_at }),
        None => emit_cpi!(VoucherSettled { channel: channel_key, block: block_key, cumulative, delivered: a.settled }),
    }
    emit_cpi!(EscrowReleased { block: block_key, delivered: burn, released: release });
    Ok(())
}

/// One voucher of a batch. Entry `i` is the `i`-th signature of the preceding ed25519 instruction and the `i`-th
/// (channel, channel vault) pair of the remaining accounts.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct BatchVoucher {
    pub cumulative: u64,
    pub expires_at: i64,
}

#[event_cpi]
#[derive(Accounts)]
pub struct SettleBatch<'info> {
    pub relayer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = block.provider @ CuspError::WrongAccount, has_one = bond_vault @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = escrow @ CuspError::WrongAccount, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut)]
    pub claim_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    /// CHECK: the instructions sysvar, read to find the vouchers' ed25519 verification.
    #[account(address = solana_sdk_ids::sysvar::instructions::ID @ CuspError::WrongAccount)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Settle many vouchers of one block in one transaction. The block, provider, escrow and bond vault are written once,
/// and one `BatchSettled` event lists the admitted entries. An entry that can no longer settle (its channel closed, a
/// newer voucher already settled, its signer changed, its rate limit reached, ...) is skipped with a `VoucherSkipped`
/// event instead of failing the batch, so one buyer cannot make the gateway's whole batch revert. A batch that does
/// not match its signature instruction fails.
pub fn handle_settle_batch<'info>(ctx: Context<'info, SettleBatch<'info>>, vouchers: Vec<BatchVoucher>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let n = vouchers.len();
    require!(n > 0 && n <= MAX_BATCH, CuspError::BatchSize);
    require!(ctx.remaining_accounts.len() == 2 * n, CuspError::BatchMismatch);
    check_settle_window(&ctx.accounts.config, &ctx.accounts.block, now)?;
    let signed = SignedVouchers::load(&ctx.accounts.instructions.to_account_info(), n)?;
    let block_key = ctx.accounts.block.key();
    let mut delivered = 0u64;
    let mut count = 0u64;
    let mut entries: Vec<BatchEntry> = Vec::with_capacity(n);

    for (i, v) in vouchers.iter().enumerate() {
        let ch_info = &ctx.remaining_accounts[2 * i];
        let vault_info = &ctx.remaining_accounts[2 * i + 1];
        let (pk, msg) = signed.entry(i)?;
        require!(msg.len() == VOUCHER_LEN && msg == voucher_message(ch_info.key, v.cumulative, v.expires_at), CuspError::WrongVoucherMessage);
        // A channel closed since the batch was built is skipped, not fatal.
        if ch_info.owner != &crate::ID || ch_info.data_is_empty() {
            emit_cpi!(VoucherSkipped { channel: ch_info.key(), cumulative: v.cumulative, reason: SkipReason::ChannelClosed });
            continue;
        }
        let mut channel: Account<'info, Channel> = Account::try_from(ch_info)?;
        require_keys_eq!(channel.block, block_key, CuspError::WrongAccount);
        require_keys_eq!(channel.vault, vault_info.key(), CuspError::WrongAccount);
        require!(vault_info.is_writable && ch_info.is_writable, CuspError::WrongAccount);
        let a = match admit(&ctx.accounts.config, &mut ctx.accounts.block, &mut channel, pk, v.cumulative, v.expires_at, now) {
            Ok(a) => a,
            Err(reason) => {
                emit_cpi!(VoucherSkipped { channel: ch_info.key(), cumulative: v.cumulative, reason });
                continue;
            }
        };
        let burn = a.matured + a.settled;
        let owner = channel.owner;
        let cbump = [channel.bump];
        let cseeds: &[&[u8]] = &[Channel::SEED, block_key.as_ref(), owner.as_ref(), &cbump];
        burn_from_pda(&ctx.accounts.token_program, ctx.accounts.claim_mint.to_account_info(), vault_info.clone(), ch_info.clone(), &[cseeds], burn)?;
        channel.exit(&crate::ID)?;
        delivered = delivered.checked_add(burn).ok_or(CuspError::Overflow)?;
        count += (burn > 0) as u64;
        let outcome = match a.queued_until {
            Some(unlocks_at) => BatchOutcome::Queued { unlocks_at },
            None => BatchOutcome::Settled { delivered: burn },
        };
        entries.push(BatchEntry { channel: ch_info.key(), cumulative: v.cumulative, outcome });
    }

    let release = record_delivery(
        &ctx.accounts.token_program,
        ctx.accounts.escrow.to_account_info(),
        &ctx.accounts.usdc_mint,
        ctx.accounts.bond_vault.to_account_info(),
        &mut ctx.accounts.block,
        &mut ctx.accounts.provider,
        delivered,
        count,
    )?;
    emit_cpi!(BatchSettled { block: block_key, entries, delivered, released: release });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct FinalizeSettlement<'info> {
    pub cranker: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = block.provider @ CuspError::WrongAccount, has_one = bond_vault @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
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
    pub token_program: Program<'info, Token>,
}

/// Permissionless: applies a managed settlement once its lock has passed. It was accepted inside the settlement
/// window, so it applies even after the grace period; the block cannot settle until it has.
pub fn handle_finalize_settlement(ctx: Context<FinalizeSettlement>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    require_not_frozen(config, now)?;
    let ch = &mut ctx.accounts.channel;
    require!(!config.is_paused(now) || ch.close_requested_at != 0, CuspError::Paused);
    require!(ctx.accounts.block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(ch.has_pending(), CuspError::NoPendingSettlement);
    require!(now >= ch.pending_since.saturating_add(MANAGED_LOCK_SECS), CuspError::SettlementLocked);
    let amount = ch.pending_cumulative - ch.settled;
    ch.settled = ch.pending_cumulative;
    let cumulative = ch.settled;
    let block_key = ctx.accounts.block.key();
    ctx.accounts.block.pending_settlements = ctx.accounts.block.pending_settlements.saturating_sub(1);
    let channel = &ctx.accounts.channel;
    let owner = channel.owner;
    let cbump = [channel.bump];
    let cseeds: &[&[u8]] = &[Channel::SEED, block_key.as_ref(), owner.as_ref(), &cbump];
    burn_from_pda(&ctx.accounts.token_program, ctx.accounts.claim_mint.to_account_info(), ctx.accounts.channel_vault.to_account_info(), channel.to_account_info(), &[cseeds], amount)?;
    let channel_key = channel.key();
    let release = record_delivery(
        &ctx.accounts.token_program,
        ctx.accounts.escrow.to_account_info(),
        &ctx.accounts.usdc_mint,
        ctx.accounts.bond_vault.to_account_info(),
        &mut ctx.accounts.block,
        &mut ctx.accounts.provider,
        amount,
        1,
    )?;
    emit_cpi!(VoucherSettled { channel: channel_key, block: block_key, cumulative, delivered: amount });
    emit_cpi!(EscrowReleased { block: block_key, delivered: amount, released: release });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct CancelSettlement<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, has_one = block @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
}

/// The guardian (or the admin) cancels a managed settlement during its lock, for example because the service's
/// signing key was compromised. Nothing was burned or released yet, so the buyer's claims stay in the channel.
pub fn handle_cancel_settlement(ctx: Context<CancelSettlement>) -> Result<()> {
    let config = &ctx.accounts.config;
    let who = ctx.accounts.signer.key();
    require!(who == config.admin || (who == config.guardian && config.guardian != Pubkey::default()), CuspError::NotGuardian);
    let ch = &mut ctx.accounts.channel;
    require!(ch.has_pending(), CuspError::NoPendingSettlement);
    let cumulative = ch.pending_cumulative;
    ch.pending_cumulative = ch.settled;
    ch.pending_since = 0;
    let key = ch.key();
    let b = &mut ctx.accounts.block;
    b.pending_settlements = b.pending_settlements.saturating_sub(1);
    emit_cpi!(SettlementCancelled { channel: key, cumulative, by: who });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct SetSigner<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
}

/// The owner replaces its voucher key and policy, effective at once. Works while paused or frozen: it only ever
/// narrows what can settle.
pub fn handle_set_signer(ctx: Context<SetSigner>, signer: Pubkey, policy: SignerPolicy) -> Result<()> {
    let c = &mut ctx.accounts.channel;
    c.signer = signer;
    c.policy = policy;
    let key = c.key();
    emit_cpi!(SignerChanged { channel: key, signer, policy });
    Ok(())
}

/// The owner revokes its voucher key at once: nothing more settles until it sets a new one.
pub fn handle_revoke_signer(ctx: Context<SetSigner>) -> Result<()> {
    let c = &mut ctx.accounts.channel;
    c.signer = Pubkey::default();
    let (key, policy) = (c.key(), c.policy);
    emit_cpi!(SignerChanged { channel: key, signer: Pubkey::default(), policy });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct RequestCloseChannel<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub block: Box<Account<'info, Block>>,
    #[account(mut, has_one = owner @ CuspError::WrongAccount, has_one = block @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
}

/// Starts the dispute period: the provider has `channel_dispute_secs` of channel time to settle its latest voucher.
/// Halts from here on stop that clock, and settlement stays open for this channel while the protocol is paused.
pub fn handle_request_close_channel(ctx: Context<RequestCloseChannel>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require_not_frozen(&ctx.accounts.config, now)?;
    let c = &mut ctx.accounts.channel;
    require!(c.close_requested_at == 0, CuspError::ChannelClosing);
    c.close_requested_at = now;
    c.close_halt_base = ctx.accounts.config.halted_secs(now);
    let (key, block) = (c.key(), c.block);
    emit_cpi!(CloseRequested { channel: key, block, requested_at: now });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct CloseChannel<'info> {
    /// The owner, or anyone once the block is settled (cleanup; rent goes to the rent payer, claims to the owner).
    pub closer: Signer<'info>,
    /// CHECK: the channel's owner, checked against the channel.
    #[account(address = channel.owner @ CuspError::WrongAccount)]
    pub owner: UncheckedAccount<'info>,
    /// CHECK: whoever paid the channel's rent, checked against the channel; receives it back.
    #[account(mut, address = channel.rent_payer @ CuspError::WrongAccount)]
    pub rent_payer: UncheckedAccount<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = claim_mint @ CuspError::WrongAccount)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, close = rent_payer, has_one = block @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
    #[account(mut, address = channel.vault @ CuspError::WrongAccount)]
    pub channel_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub claim_mint: Box<Account<'info, Mint>>,
    /// Needed when claims go back to the owner: unserved claims before settlement, or expired claims after it
    /// while part of the expired escrow is waiting to be redeemed.
    #[account(mut, token::mint = claim_mint, token::authority = owner)]
    pub owner_claims: Option<Box<Account<'info, TokenAccount>>>,
    pub token_program: Program<'info, Token>,
}

/// After the dispute period, or once the block is settled. Before settlement unserved claims go back to the owner,
/// who can resell them or open a new channel. After settlement they have expired: they go back to the owner when
/// the block withheld expired escrow for their holders (to redeem with `redeem_expired`), and are burned otherwise;
/// anyone may then close the channel so the block's accounts can be reclaimed.
pub fn handle_close_channel(ctx: Context<CloseChannel>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &ctx.accounts.config;
    require_not_frozen(config, now)?;
    let block = &mut ctx.accounts.block;
    let channel = &ctx.accounts.channel;
    let settled = block.state == BlockState::Settled;
    let finished = settled || block.state == BlockState::Cancelled;
    require!(finished || channel.dispute_over(config, block, now), CuspError::ChannelNotClosable);
    require!(settled || ctx.accounts.closer.key() == channel.owner, CuspError::WrongAccount);
    require!(!channel.has_pending(), CuspError::SettlementPending);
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
    let unserved = held - missed_held;
    let keep_expired = settled && block.expiry_unredeemed() > 0;
    let (returned, burned) = if !settled || keep_expired { (unserved, missed_held) } else { (0, held) };
    burn_from_pda(tp, ctx.accounts.claim_mint.to_account_info(), ctx.accounts.channel_vault.to_account_info(), channel_info.clone(), &[cseeds], burned)?;
    if returned > 0 {
        let to = ctx.accounts.owner_claims.as_ref().ok_or_else(|| error!(CuspError::WrongAccount))?;
        pay_from_pda(
            tp,
            ctx.accounts.channel_vault.to_account_info(),
            ctx.accounts.claim_mint.to_account_info(),
            ctx.accounts.claim_mint.decimals,
            to.to_account_info(),
            channel_info.clone(),
            &[cseeds],
            returned,
        )?;
    }
    close_pda_token_account(tp, ctx.accounts.channel_vault.to_account_info(), ctx.accounts.rent_payer.to_account_info(), channel_info, &[cseeds])?;
    block.open_channels = block.open_channels.saturating_sub(1);
    let key = channel.key();
    emit_cpi!(ChannelClosed { channel: key, returned, burned });
    Ok(())
}
