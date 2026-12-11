//! Attestation: the verification service records missed deliveries and the measurements behind the CUSP Score
//! (latency, uptime probes, spot checks against reference outputs).

use anchor_lang::prelude::*;

use crate::{
    error::CuspError,
    events::{MissReported, ProviderAttested},
    instructions::shared::require_live,
    math::score_bps,
    state::*,
};

#[derive(Accounts)]
pub struct ReportMiss<'info> {
    pub attestor: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = attestor @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = block.provider @ CuspError::WrongAccount)]
    pub provider: Box<Account<'info, Provider>>,
    #[account(mut)]
    pub block: Box<Account<'info, Block>>,
    #[account(mut, has_one = block @ CuspError::WrongAccount)]
    pub channel: Box<Account<'info, Channel>>,
}

/// A request the buyer's channel could pay for was routed to the provider inside the delivery window and not
/// served. Those tokens become refundable at settlement, with a penalty from the bond. `evidence` is the hash of
/// the gateway's failure log for the batch.
pub fn handle_report_miss(ctx: Context<ReportMiss>, tokens: u64, evidence: [u8; 32]) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let block = &mut ctx.accounts.block;
    let channel = &mut ctx.accounts.channel;
    require_live(&ctx.accounts.config)?;
    require!(block.state == BlockState::Cleared, CuspError::WrongBlockState);
    require!(now >= block.window_start, CuspError::WindowNotOpen);
    require!(now <= block.window_end.saturating_add(block.settle_grace_secs), CuspError::GraceOver);
    require!(tokens > 0, CuspError::ZeroAmount);
    require!(tokens <= channel.available(), CuspError::MissExceedsBalance);
    if channel.missed == 0 {
        block.refund_channels += 1;
    }
    channel.missed += tokens;
    block.missed = block.missed.checked_add(tokens).ok_or(CuspError::Overflow)?;
    let p = &mut ctx.accounts.provider;
    p.tokens_missed = p.tokens_missed.checked_add(tokens).ok_or(CuspError::Overflow)?;
    p.score_bps = score_bps(p);
    emit!(MissReported { channel: channel.key(), block: block.key(), provider: p.key(), tokens, evidence });
    Ok(())
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct AttestationInput {
    pub latency_ms_sum: u64,
    pub latency_samples: u32,
    pub latency_ms_max: u32,
    pub probes_ok: u32,
    pub probes_total: u32,
    pub spot_passed: u32,
    pub spot_failed: u32,
    /// Hash of the attestor's raw measurement log for this batch.
    pub evidence: [u8; 32],
}

#[derive(Accounts)]
pub struct AttestProvider<'info> {
    pub attestor: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = attestor @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub provider: Box<Account<'info, Provider>>,
}

pub fn handle_attest_provider(ctx: Context<AttestProvider>, a: AttestationInput) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    require!(a.probes_ok <= a.probes_total, CuspError::InvalidAttestation);
    require!(a.latency_samples > 0 || a.latency_ms_sum == 0, CuspError::InvalidAttestation);
    let p = &mut ctx.accounts.provider;
    let o = || error!(CuspError::Overflow);
    p.latency_ms_sum = p.latency_ms_sum.checked_add(a.latency_ms_sum).ok_or_else(o)?;
    p.latency_samples = p.latency_samples.checked_add(a.latency_samples as u64).ok_or_else(o)?;
    p.latency_ms_max = p.latency_ms_max.max(a.latency_ms_max);
    p.probes_ok = p.probes_ok.checked_add(a.probes_ok as u64).ok_or_else(o)?;
    p.probes_total = p.probes_total.checked_add(a.probes_total as u64).ok_or_else(o)?;
    p.spot_checks_passed = p.spot_checks_passed.checked_add(a.spot_passed).ok_or_else(o)?;
    p.spot_checks_failed = p.spot_checks_failed.checked_add(a.spot_failed).ok_or_else(o)?;
    p.score_bps = score_bps(p);
    emit!(ProviderAttested {
        provider: p.key(),
        latency_samples: a.latency_samples,
        probes_ok: a.probes_ok,
        probes_total: a.probes_total,
        spot_passed: a.spot_passed,
        spot_failed: a.spot_failed,
        score_bps: p.score_bps,
        evidence: a.evidence
    });
    Ok(())
}
