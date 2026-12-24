#![deny(warnings)]
#![allow(unexpected_cfgs)]
//! CUSP program v2: the on-chain half of an open marketplace for AI inference (`docs/spec.md` section 8).
//!
//! The program is off the per-request path. It holds provider identity and stake, receipt keys, posted prices,
//! evidence roots (hourly receipts, daily usage and scores), per-provider scores anyone can update with a Merkle
//! proof, and the escrow that funds open-model developers. It never judges whether a model ran: named verifiers
//! check that off chain and post roots here. Requests are paid over the Solana Foundation payment-channels program,
//! not this one.
//!
//! Events are Anchor events in the transaction log (`emit!`, `Program data:` lines). Every instruction emits at most
//! one small event, well inside the log limit.

pub mod error;
pub mod events;
pub mod instructions;
pub mod merkle;
#[cfg(not(target_os = "solana"))]
pub mod score;
pub mod state;
pub mod voucher;

use anchor_lang::prelude::*;

pub use instructions::*;
pub use state::*;

// Devnet (and localnet) program id. The keypair is not in the repository (protocol/keys/README.md).
#[cfg(not(feature = "mainnet"))]
declare_id!("84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE");

// Mainnet program id, generated offline in the key ceremony (docs/mainnet-readiness.md) and pasted here. Until then
// it is the system program's address, where nothing can be deployed, and protocol/scripts/build.sh --mainnet
// refuses to produce a release artifact.
#[cfg(feature = "mainnet")]
declare_id!("11111111111111111111111111111111");

/// security.txt (the `solana-security-txt` format, written out so the program needs no extra crate).
#[cfg(not(feature = "no-entrypoint"))]
#[allow(non_upper_case_globals)]
#[no_mangle]
#[cfg_attr(target_os = "solana", link_section = ".security.txt")]
pub static security_txt: &str = concat!(
    "=======BEGIN SECURITY.TXT V1=======\0",
    "name\0",
    "CUSP\0",
    "project_url\0",
    "https://github.com/Adityaakr/cusp-market\0",
    "contacts\0",
    "UNSET (set in the key ceremony, docs/mainnet-readiness.md)\0",
    "policy\0",
    "UNSET (set in the key ceremony, docs/mainnet-readiness.md)\0",
    "preferred_languages\0",
    "en\0",
    "source_code\0",
    "https://github.com/Adityaakr/cusp-market\0",
    "=======END SECURITY.TXT V1=======\0"
);

#[program]
pub mod cusp {
    use super::*;

    // Governance.

    /// Signed by the program's upgrade authority. Sets the admin, every role and the parameters, and creates the
    /// open-weights pool.
    pub fn init_config(ctx: Context<InitConfig>, admin: Pubkey, roles: Roles, params: ConfigParams) -> Result<()> {
        instructions::config::handle_init_config(ctx, admin, roles, params)
    }

    pub fn update_config(ctx: Context<AdminOnly>, params: ConfigParams) -> Result<()> {
        instructions::config::handle_update_config(ctx, params)
    }

    pub fn set_role(ctx: Context<AdminOnly>, role: events::Role, slot: u8, key: Pubkey) -> Result<()> {
        instructions::config::handle_set_role(ctx, role, slot, key)
    }

    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        instructions::config::handle_propose_admin(ctx, new_admin)
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        instructions::config::handle_accept_admin(ctx)
    }

    pub fn set_usdc_mint(ctx: Context<SetUsdcMint>) -> Result<()> {
        instructions::config::handle_set_usdc_mint(ctx)
    }

    pub fn allow_stake_mint(ctx: Context<AllowStakeMint>) -> Result<()> {
        instructions::config::handle_allow_stake_mint(ctx)
    }

    pub fn disallow_stake_mint(ctx: Context<DisallowStakeMint>) -> Result<()> {
        instructions::config::handle_disallow_stake_mint(ctx)
    }

    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        instructions::config::handle_set_paused(ctx, paused)
    }

    // Models.

    pub fn register_model(ctx: Context<RegisterModel>, args: RegisterModelArgs) -> Result<()> {
        instructions::models::handle_register_model(ctx, args)
    }

    pub fn correct_model(ctx: Context<CorrectModel>, args: RegisterModelArgs) -> Result<()> {
        instructions::models::handle_correct_model(ctx, args)
    }

    pub fn attest_model_claim(ctx: Context<ClaimAction>, payout: Pubkey, royalty_bps: u16, evidence_hash: [u8; 32]) -> Result<()> {
        instructions::claims::handle_attest_model_claim(ctx, payout, royalty_bps, evidence_hash)
    }

    pub fn challenge_model_claim(ctx: Context<ClaimAction>, evidence_hash: [u8; 32]) -> Result<()> {
        instructions::claims::handle_challenge_model_claim(ctx, evidence_hash)
    }

    pub fn resolve_model_claim(ctx: Context<ClaimAction>, uphold_claim: bool) -> Result<()> {
        instructions::claims::handle_resolve_model_claim(ctx, uphold_claim)
    }

    pub fn finalize_model_claim(ctx: Context<ClaimAction>) -> Result<()> {
        instructions::claims::handle_finalize_model_claim(ctx)
    }

    pub fn set_royalty(ctx: Context<ClaimAction>, royalty_bps: u16) -> Result<()> {
        instructions::claims::handle_set_royalty(ctx, royalty_bps)
    }

    pub fn withdraw_royalty(ctx: Context<VaultAction>, amount: u64) -> Result<()> {
        instructions::claims::handle_withdraw_royalty(ctx, amount)
    }

    pub fn sweep_unclaimed(ctx: Context<VaultAction>) -> Result<()> {
        instructions::claims::handle_sweep_unclaimed(ctx)
    }

    // Providers.

    pub fn register_provider(ctx: Context<RegisterProvider>, name: String, manifest_uri: String, manifest_hash: [u8; 32], stake: u64) -> Result<()> {
        instructions::providers::handle_register_provider(ctx, name, manifest_uri, manifest_hash, stake)
    }

    pub fn update_provider(ctx: Context<UpdateProvider>, name: Option<String>, manifest_uri: Option<String>, manifest_hash: Option<[u8; 32]>, agent_asset: Option<Pubkey>) -> Result<()> {
        instructions::providers::handle_update_provider(ctx, name, manifest_uri, manifest_hash, agent_asset)
    }

    pub fn add_receipt_key(ctx: Context<AddReceiptKey>) -> Result<()> {
        instructions::providers::handle_add_receipt_key(ctx)
    }

    pub fn remove_receipt_key(ctx: Context<RemoveReceiptKey>) -> Result<()> {
        instructions::providers::handle_remove_receipt_key(ctx)
    }

    pub fn add_stake(ctx: Context<ProviderStake>, amount: u64) -> Result<()> {
        instructions::providers::handle_add_stake(ctx, amount)
    }

    pub fn request_unstake(ctx: Context<ProviderStake>, amount: u64) -> Result<()> {
        instructions::providers::handle_request_unstake(ctx, amount)
    }

    pub fn withdraw_stake(ctx: Context<ProviderStake>) -> Result<()> {
        instructions::providers::handle_withdraw_stake(ctx)
    }

    pub fn set_provider_status(ctx: Context<SetProviderStatus>, status: ProviderStatus, reason_hash: [u8; 32]) -> Result<()> {
        instructions::providers::handle_set_provider_status(ctx, status, reason_hash)
    }

    pub fn set_leg2_channel(ctx: Context<SetLeg2Channel>, channel: Pubkey) -> Result<()> {
        instructions::providers::handle_set_leg2_channel(ctx, channel)
    }

    // Offers.

    pub fn upsert_offer(ctx: Context<UpsertOffer>, manifest_root: [u8; 32], terms: OfferTerms) -> Result<()> {
        instructions::offers::handle_upsert_offer(ctx, manifest_root, terms)
    }

    pub fn close_offer(ctx: Context<CloseOffer>) -> Result<()> {
        instructions::offers::handle_close_offer(ctx)
    }

    // Evidence and scores.

    pub fn anchor_epoch(ctx: Context<AnchorEpoch>, kind: AnchorKind, epoch: u64, root: [u8; 32], leaves_hash: [u8; 32], uri: String, count: u32) -> Result<()> {
        instructions::evidence::handle_anchor_epoch(ctx, kind, epoch, root, leaves_hash, uri, count)
    }

    pub fn post_score(ctx: Context<PostScore>, epoch: u64, leaf: merkle::ScoreLeaf, proof: Vec<[u8; 32]>) -> Result<()> {
        instructions::evidence::handle_post_score(ctx, epoch, leaf, proof)
    }

    // Developer money.

    pub fn fund_dev_vaults<'info>(ctx: Context<'info, FundDevVaults<'info>>, epoch: u64, total: u64, entries: Vec<FundEntry>) -> Result<()> {
        instructions::devmoney::handle_fund_dev_vaults(ctx, epoch, total, entries)
    }

    pub fn distribute_pool<'info>(ctx: Context<'info, DistributePool<'info>>, epoch: u64, total: u64, entries: Vec<FundEntry>) -> Result<()> {
        instructions::devmoney::handle_distribute_pool(ctx, epoch, total, entries)
    }
}
