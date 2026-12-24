//! Posted prices. One offer per (provider, model build); every change bumps its version, and the gateway bills at
//! the version the receipt names. Closing keeps the account (and the version counter), so a version number is never
//! reused for different prices.

use anchor_lang::prelude::*;

use crate::{
    error::CuspError,
    events::OfferUpserted,
    instructions::shared::{check_string, require_live},
    state::*,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct OfferTerms {
    /// Micro-USDC per 1M input tokens.
    pub price_in: u64,
    /// Micro-USDC per 1M output tokens.
    pub price_out: u64,
    /// Micro-USDC per 1M cached input tokens; at most `price_in`.
    pub price_cached: u64,
    pub context_length: u32,
    pub max_output: u32,
    pub quantization: String,
    /// `OFFER_TOOLS | OFFER_JSON | OFFER_REASONING | OFFER_STREAMING`.
    pub flags: u32,
}

impl OfferTerms {
    fn validate(&self) -> Result<()> {
        require!(self.context_length > 0 && self.max_output > 0 && self.max_output <= self.context_length, CuspError::InvalidOffer);
        require!(self.price_cached <= self.price_in, CuspError::InvalidOffer);
        require!(self.flags & !(OFFER_TOOLS | OFFER_JSON | OFFER_REASONING | OFFER_STREAMING) == 0, CuspError::InvalidOffer);
        check_string(&self.quantization, MAX_QUANT)
    }
}

#[event_cpi]
#[derive(Accounts)]
#[instruction(manifest_root: [u8; 32])]
pub struct UpsertOffer<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::NotProvider)]
    pub provider: Box<Account<'info, Provider>>,
    /// Offers exist only for registered model builds.
    #[account(seeds = [ModelEntry::SEED, manifest_root.as_ref()], bump = model.bump)]
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(init_if_needed, payer = authority, space = 8 + Offer::INIT_SPACE, seeds = [Offer::SEED, authority.key().as_ref(), manifest_root.as_ref()], bump)]
    pub offer: Box<Account<'info, Offer>>,
    pub system_program: Program<'info, System>,
}

pub fn handle_upsert_offer(ctx: Context<UpsertOffer>, manifest_root: [u8; 32], terms: OfferTerms) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    terms.validate()?;
    require!(ctx.accounts.provider.is_open(), CuspError::ProviderClosed);
    let o = &mut ctx.accounts.offer;
    let fresh = o.version == 0;
    if fresh {
        o.provider = ctx.accounts.authority.key();
        o.manifest_root = manifest_root;
        o.bump = ctx.bumps.offer;
    }
    if fresh || !o.active {
        let p = &mut ctx.accounts.provider;
        p.offers = p.offers.checked_add(1).ok_or(CuspError::Overflow)?;
    }
    o.price_in = terms.price_in;
    o.price_out = terms.price_out;
    o.price_cached = terms.price_cached;
    o.context_length = terms.context_length;
    o.max_output = terms.max_output;
    o.quantization = terms.quantization;
    o.flags = terms.flags;
    o.version = o.version.checked_add(1).ok_or(CuspError::Overflow)?;
    o.active = true;
    o.updated_at = Clock::get()?.unix_timestamp;
    emit_cpi!(OfferUpserted { provider: o.provider, manifest_root, version: o.version, price_in: o.price_in, price_out: o.price_out, price_cached: o.price_cached, active: true });
    Ok(())
}

#[event_cpi]
#[derive(Accounts)]
pub struct CloseOffer<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [Provider::SEED, authority.key().as_ref()], bump = provider.bump, has_one = authority @ CuspError::NotProvider)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut, seeds = [Offer::SEED, authority.key().as_ref(), offer.manifest_root.as_ref()], bump = offer.bump)]
    pub offer: Box<Account<'info, Offer>>,
}

/// Stops routing to this offer. Bumps the version, so a stale quote at the old version is recognisable. Works while
/// paused.
pub fn handle_close_offer(ctx: Context<CloseOffer>) -> Result<()> {
    let o = &mut ctx.accounts.offer;
    require!(o.active, CuspError::OfferClosed);
    o.active = false;
    o.version = o.version.checked_add(1).ok_or(CuspError::Overflow)?;
    o.updated_at = Clock::get()?.unix_timestamp;
    let p = &mut ctx.accounts.provider;
    p.offers = p.offers.saturating_sub(1);
    emit_cpi!(OfferUpserted { provider: o.provider, manifest_root: o.manifest_root, version: o.version, price_in: o.price_in, price_out: o.price_out, price_cached: o.price_cached, active: false });
    Ok(())
}
