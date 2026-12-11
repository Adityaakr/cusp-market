use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{error::CuspError, instructions::shared::pay_from_pda, state::*};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ConfigParams {
    pub attestor: Pubkey,
    pub primary_fee_bps: u16,
    pub resale_fee_bps: u16,
    pub advance_bps: u16,
    pub bond_bps: u16,
    pub penalty_bps: u16,
    pub max_dev_share_bps: u16,
    pub min_provider_bond: u64,
    pub channel_dispute_secs: i64,
    pub settle_grace_secs: i64,
    pub clear_grace_secs: i64,
}

impl ConfigParams {
    fn validate(&self) -> Result<()> {
        let b = BPS as u16;
        require!(
            self.primary_fee_bps <= b && self.resale_fee_bps <= b && self.advance_bps <= b && self.bond_bps <= b && self.penalty_bps <= b && self.max_dev_share_bps <= b,
            CuspError::InvalidBps
        );
        require!(self.advance_bps >= self.primary_fee_bps, CuspError::AdvanceBelowFee);
        require!(self.channel_dispute_secs >= 0 && self.settle_grace_secs >= 0 && self.clear_grace_secs >= 0, CuspError::InvalidDuration);
        Ok(())
    }

    fn apply(&self, c: &mut Config) {
        c.attestor = self.attestor;
        c.primary_fee_bps = self.primary_fee_bps;
        c.resale_fee_bps = self.resale_fee_bps;
        c.advance_bps = self.advance_bps;
        c.bond_bps = self.bond_bps;
        c.penalty_bps = self.penalty_bps;
        c.max_dev_share_bps = self.max_dev_share_bps;
        c.min_provider_bond = self.min_provider_bond;
        c.channel_dispute_secs = self.channel_dispute_secs;
        c.settle_grace_secs = self.settle_grace_secs;
        c.clear_grace_secs = self.clear_grace_secs;
    }
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [Config::SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, seeds = [Config::TREASURY_SEED], bump, token::mint = usdc_mint, token::authority = config, token::token_program = token_program)]
    pub treasury: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_config(ctx: Context<InitConfig>, params: ConfigParams) -> Result<()> {
    params.validate()?;
    let c = &mut ctx.accounts.config;
    c.admin = ctx.accounts.admin.key();
    c.usdc_mint = ctx.accounts.usdc_mint.key();
    c.treasury = ctx.accounts.treasury.key();
    params.apply(c);
    c.bump = ctx.bumps.config;
    c.treasury_bump = ctx.bumps.treasury;
    Ok(())
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = admin @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
}

pub fn handle_update_config(ctx: Context<UpdateConfig>, params: ConfigParams, new_admin: Option<Pubkey>) -> Result<()> {
    params.validate()?;
    let c = &mut ctx.accounts.config;
    params.apply(c);
    if let Some(a) = new_admin {
        c.admin = a;
    }
    Ok(())
}

#[derive(Accounts)]
pub struct WithdrawTreasury<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump, has_one = admin @ CuspError::WrongAccount, has_one = treasury @ CuspError::WrongAccount, has_one = usdc_mint @ CuspError::WrongAccount)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub treasury: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint)]
    pub destination: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_withdraw_treasury(ctx: Context<WithdrawTreasury>, amount: u64) -> Result<()> {
    require!(amount > 0, CuspError::ZeroAmount);
    let bump = [ctx.accounts.config.bump];
    let seeds: &[&[u8]] = &[Config::SEED, &bump];
    pay_from_pda(
        &ctx.accounts.token_program,
        ctx.accounts.treasury.to_account_info(),
        ctx.accounts.usdc_mint.to_account_info(),
        ctx.accounts.usdc_mint.decimals,
        ctx.accounts.destination.to_account_info(),
        ctx.accounts.config.to_account_info(),
        &[seeds],
        amount,
    )
}
