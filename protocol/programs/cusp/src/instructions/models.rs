//! Model builds. Anyone may register one (paying the rent); the key is the manifest root, so the same weights at the
//! same commit always land on the same account and the same developer vault, whatever the slug says. The directory
//! checks the slug and repo against Hugging Face before listing; the program only records them.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    error::CuspError,
    events::{ModelRegistered, ModelUpdated},
    instructions::shared::{check_slug, check_string, require_live},
    state::*,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct RegisterModelArgs {
    pub manifest_root: [u8; 32],
    pub slug: String,
    pub hf_repo: String,
    pub hf_commit: [u8; 20],
    pub weights_root: [u8; 32],
    pub licence_class: u8,
    pub quantization: String,
    /// The base build of a quantized or derived build, or all zeros.
    pub base_manifest: [u8; 32],
}

#[derive(Accounts)]
#[instruction(args: RegisterModelArgs)]
pub struct RegisterModel<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [Config::SEED], bump = config.bump, has_one = usdc_mint @ CuspError::InvalidMint)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = payer, space = 8 + ModelEntry::INIT_SPACE, seeds = [ModelEntry::SEED, args.manifest_root.as_ref()], bump)]
    pub model: Box<Account<'info, ModelEntry>>,
    #[account(init, payer = payer, space = 8 + DevVault::INIT_SPACE, seeds = [DevVault::SEED, args.manifest_root.as_ref()], bump)]
    pub dev_vault: Box<Account<'info, DevVault>>,
    #[account(init, payer = payer, seeds = [DevVault::VAULT_SEED, args.manifest_root.as_ref()], bump, token::mint = usdc_mint, token::authority = dev_vault, token::token_program = token_program)]
    pub vault: Box<Account<'info, TokenAccount>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Registers a model build and opens its developer vault, which accrues from the first settled use whether or not
/// anyone has claimed the model.
pub fn handle_register_model(ctx: Context<RegisterModel>, args: RegisterModelArgs) -> Result<()> {
    require_live(&ctx.accounts.config)?;
    check_slug(&args.slug)?;
    check_string(&args.hf_repo, MAX_HF_REPO)?;
    check_string(&args.quantization, MAX_QUANT)?;
    require!(args.licence_class <= LICENCE_MAX, CuspError::InvalidLicence);
    require!(args.manifest_root != [0u8; 32] && args.base_manifest != args.manifest_root, CuspError::WrongAccount);
    let now = Clock::get()?.unix_timestamp;
    let m = &mut ctx.accounts.model;
    m.manifest_root = args.manifest_root;
    m.slug = args.slug.clone();
    m.hf_repo = args.hf_repo;
    m.hf_commit = args.hf_commit;
    m.weights_root = args.weights_root;
    m.licence_class = args.licence_class;
    m.quantization = args.quantization;
    m.base_manifest = args.base_manifest;
    m.claim = ModelClaim::default();
    m.registered_by = ctx.accounts.payer.key();
    m.registered_at = now;
    m.bump = ctx.bumps.model;
    let v = &mut ctx.accounts.dev_vault;
    v.manifest_root = args.manifest_root;
    v.vault = ctx.accounts.vault.key();
    v.bucket_secs = DevVault::bucket_for(ctx.accounts.config.unclaimed_sweep_secs);
    v.bump = ctx.bumps.dev_vault;
    v.vault_bump = ctx.bumps.vault;
    let c = &mut ctx.accounts.config;
    c.models = c.models.checked_add(1).ok_or(CuspError::Overflow)?;
    emit!(ModelRegistered { manifest_root: args.manifest_root, slug: args.slug, base_manifest: args.base_manifest, registered_by: m.registered_by });
    Ok(())
}

#[derive(Accounts)]
pub struct CorrectModel<'info> {
    pub claim_verifier: Signer<'info>,
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [ModelEntry::SEED, model.manifest_root.as_ref()], bump = model.bump)]
    pub model: Box<Account<'info, ModelEntry>>,
}

/// Registration is open, so anyone could take a manifest root first with a wrong slug or repo. The claim verifier,
/// which recomputes manifests from Hugging Face, rewrites the descriptive fields; the root, the vault and the claim
/// never change.
pub fn handle_correct_model(ctx: Context<CorrectModel>, args: RegisterModelArgs) -> Result<()> {
    require!(ctx.accounts.config.is_claim_verifier(&ctx.accounts.claim_verifier.key()), CuspError::NotClaimVerifier);
    let m = &mut ctx.accounts.model;
    require!(args.manifest_root == m.manifest_root, CuspError::WrongAccount);
    check_slug(&args.slug)?;
    check_string(&args.hf_repo, MAX_HF_REPO)?;
    check_string(&args.quantization, MAX_QUANT)?;
    require!(args.licence_class <= LICENCE_MAX, CuspError::InvalidLicence);
    require!(args.base_manifest != args.manifest_root, CuspError::WrongAccount);
    m.slug = args.slug.clone();
    m.hf_repo = args.hf_repo;
    m.hf_commit = args.hf_commit;
    m.weights_root = args.weights_root;
    m.licence_class = args.licence_class;
    m.quantization = args.quantization;
    m.base_manifest = args.base_manifest;
    emit!(ModelUpdated { manifest_root: m.manifest_root, slug: args.slug, base_manifest: m.base_manifest, by: ctx.accounts.claim_verifier.key() });
    Ok(())
}
