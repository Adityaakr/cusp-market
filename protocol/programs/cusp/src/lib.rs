#![deny(warnings)]
#![allow(unexpected_cfgs)]
//! CUSP: the forward market for inference on Solana.
//!
//! Bonded providers presell blocks of inference as SPL claim tokens through a sealed uniform-price auction. Buyers
//! pay USDC into escrow; 30% is advanced to the provider at sale (the 5% primary fee comes out of it) and the rest is
//! released as signed delivery vouchers are settled through payment channels. Unused claims resell on a board
//! (1% fee). Missed deliveries are refunded at the clearing price plus a penalty slashed from the provider's bond.
//! A share of every fee can be routed to the developer of the model being served. Every delivery, miss, latency
//! sample and spot check feeds the provider's on-chain CUSP Score; every clearing and resale price is a point on
//! the CUSP Curve.
//!
//! Governance is an admin key (meant to be a timelocked Squads multisig vault) with a two-step handover and per-role
//! setters, a guardian that can start a pause that lapses after 72 h, an emergency role that can freeze (exits
//! included) for up to 72 h and remove the guardian or attestor, and a fee recipient that is the only place
//! treasury funds can go. Events are emitted through self-CPI (`emit_cpi!`), so log truncation never drops them.

pub mod error;
pub mod events;
pub mod instructions;
pub mod math;
pub mod state;
pub mod voucher;

use anchor_lang::prelude::*;

pub use instructions::*;
pub use state::*;

// Localnet program id. Its keypair is committed in protocol/keys for local runs, so it must never be used on a public
// cluster.
#[cfg(not(feature = "mainnet"))]
declare_id!("7JkpSxtF48dJx37B5A8oMPYg6cpxRhSXnPntvo7KRLhM");

// Mainnet program id, generated offline in the key ceremony (docs/mainnet-readiness.md) and pasted here. Until then
// it is the system program's address, where nothing can be deployed, and protocol/scripts/build.sh --mainnet
// refuses to produce a release artifact.
#[cfg(feature = "mainnet")]
declare_id!("11111111111111111111111111111111");

/// security.txt (the `solana-security-txt` format, written out here so the program needs no extra crate): explorers
/// and auditors read the program's security contact from this section of the deployed binary. The contact fields
/// are placeholders until the key ceremony; `protocol/scripts/build.sh --mainnet` refuses to build while any field
/// still says `UNSET`.
#[cfg(not(feature = "no-entrypoint"))]
#[allow(non_upper_case_globals)]
#[no_mangle]
#[cfg_attr(target_os = "solana", link_section = ".security.txt")]
pub static security_txt: &str = concat!(
    "=======BEGIN SECURITY.TXT V1=======\0",
    "name\0",
    "CUSP\0",
    "project_url\0",
    "UNSET (set in the key ceremony, docs/mainnet-readiness.md)\0",
    "contacts\0",
    "UNSET (set in the key ceremony, docs/mainnet-readiness.md)\0",
    "policy\0",
    "UNSET (set in the key ceremony, docs/mainnet-readiness.md)\0",
    "preferred_languages\0",
    "en\0",
    "=======END SECURITY.TXT V1=======\0"
);

#[program]
pub mod cusp {
    use super::*;

    // Governance: config, admin handover, emergency pause, treasury.

    /// Signed by the program's upgrade authority; sets the admin (e.g. a Squads multisig vault) and every role.
    pub fn init_config(ctx: Context<InitConfig>, admin: Pubkey, roles: Roles, params: ConfigParams) -> Result<()> {
        instructions::config::handle_init_config(ctx, admin, roles, params)
    }

    pub fn update_config(ctx: Context<AdminOnly>, params: ConfigParams) -> Result<()> {
        instructions::config::handle_update_config(ctx, params)
    }

    pub fn set_role(ctx: Context<AdminOnly>, role: events::Role, key: Pubkey) -> Result<()> {
        instructions::config::handle_set_role(ctx, role, key)
    }

    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        instructions::config::handle_propose_admin(ctx, new_admin)
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        instructions::config::handle_accept_admin(ctx)
    }

    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        instructions::config::handle_set_paused(ctx, paused)
    }

    pub fn freeze(ctx: Context<EmergencyOnly>) -> Result<()> {
        instructions::config::handle_freeze(ctx)
    }

    pub fn unfreeze(ctx: Context<EmergencyOnly>) -> Result<()> {
        instructions::config::handle_unfreeze(ctx)
    }

    pub fn remove_role(ctx: Context<EmergencyOnly>, role: events::Role) -> Result<()> {
        instructions::config::handle_remove_role(ctx, role)
    }

    pub fn withdraw_treasury(ctx: Context<WithdrawTreasury>, amount: u64) -> Result<()> {
        instructions::config::handle_withdraw_treasury(ctx, amount)
    }

    // Registry: models and providers.

    pub fn register_model(ctx: Context<RegisterModel>, model_hash: [u8; 32], model_id: String, weights_hash: [u8; 32], developer: Pubkey, dev_share_bps: u16) -> Result<()> {
        instructions::registry::handle_register_model(ctx, model_hash, model_id, weights_hash, developer, dev_share_bps)
    }

    pub fn update_model(ctx: Context<UpdateModel>, new_developer: Pubkey, dev_share_bps: u16) -> Result<()> {
        instructions::registry::handle_update_model(ctx, new_developer, dev_share_bps)
    }

    pub fn verify_model(ctx: Context<VerifyModel>, verified: bool) -> Result<()> {
        instructions::registry::handle_verify_model(ctx, verified)
    }

    pub fn claim_dev_fees(ctx: Context<ClaimDevFees>) -> Result<()> {
        instructions::registry::handle_claim_dev_fees(ctx)
    }

    pub fn register_provider(
        ctx: Context<RegisterProvider>,
        name: String,
        manifest_hash: [u8; 32],
        receipt_signers: Vec<Pubkey>,
        statement_signer: Pubkey,
        bond: u64,
    ) -> Result<()> {
        instructions::registry::handle_register_provider(ctx, name, manifest_hash, receipt_signers, statement_signer, bond)
    }

    pub fn top_up_bond(ctx: Context<ProviderBond>, amount: u64) -> Result<()> {
        instructions::registry::handle_top_up_bond(ctx, amount)
    }

    pub fn withdraw_bond(ctx: Context<ProviderBond>, amount: u64) -> Result<()> {
        instructions::registry::handle_withdraw_bond(ctx, amount)
    }

    pub fn update_provider(
        ctx: Context<UpdateProvider>,
        name: Option<String>,
        manifest_hash: Option<[u8; 32]>,
        receipt_signers: Option<Vec<Pubkey>>,
        statement_signer: Option<Pubkey>,
    ) -> Result<()> {
        instructions::registry::handle_update_provider(ctx, name, manifest_hash, receipt_signers, statement_signer)
    }

    // Primary sale: sealed uniform-price auction.

    pub fn list_block(ctx: Context<ListBlock>, block_id: u64, params: ListBlockParams) -> Result<()> {
        instructions::auction::handle_list_block(ctx, block_id, params)
    }

    pub fn commit_bid(ctx: Context<CommitBid>, commitment: [u8; 32], deposit: u64) -> Result<()> {
        instructions::auction::handle_commit_bid(ctx, commitment, deposit)
    }

    pub fn reveal_bid(ctx: Context<RevealBid>, price: u64, qty: u64, salt: [u8; 32]) -> Result<()> {
        instructions::auction::handle_reveal_bid(ctx, price, qty, salt)
    }

    pub fn clear_auction(ctx: Context<ClearAuction>) -> Result<()> {
        instructions::auction::handle_clear_auction(ctx)
    }

    pub fn settle_bid(ctx: Context<SettleBid>) -> Result<()> {
        instructions::auction::handle_settle_bid(ctx)
    }

    pub fn cancel_block(ctx: Context<CancelBlock>) -> Result<()> {
        instructions::auction::handle_cancel_block(ctx)
    }

    // Redemption: payment channels of claim tokens, settled with buyer-signed vouchers.

    pub fn open_channel(ctx: Context<OpenChannel>, amount: u64, signer: Pubkey, policy: SignerPolicy) -> Result<()> {
        instructions::channel::handle_open_channel(ctx, amount, signer, policy)
    }

    pub fn fund_channel(ctx: Context<FundChannel>, amount: u64) -> Result<()> {
        instructions::channel::handle_fund_channel(ctx, amount)
    }

    pub fn settle_channel(ctx: Context<SettleChannel>, cumulative: u64, expires_at: i64) -> Result<()> {
        instructions::channel::handle_settle_channel(ctx, cumulative, expires_at)
    }

    pub fn settle_batch<'info>(ctx: Context<'info, SettleBatch<'info>>, vouchers: Vec<BatchVoucher>) -> Result<()> {
        instructions::channel::handle_settle_batch(ctx, vouchers)
    }

    pub fn finalize_settlement(ctx: Context<FinalizeSettlement>) -> Result<()> {
        instructions::channel::handle_finalize_settlement(ctx)
    }

    pub fn cancel_settlement(ctx: Context<CancelSettlement>) -> Result<()> {
        instructions::channel::handle_cancel_settlement(ctx)
    }

    pub fn set_signer(ctx: Context<SetSigner>, signer: Pubkey, policy: SignerPolicy) -> Result<()> {
        instructions::channel::handle_set_signer(ctx, signer, policy)
    }

    pub fn revoke_signer(ctx: Context<SetSigner>) -> Result<()> {
        instructions::channel::handle_revoke_signer(ctx)
    }

    pub fn request_close_channel(ctx: Context<RequestCloseChannel>) -> Result<()> {
        instructions::channel::handle_request_close_channel(ctx)
    }

    pub fn close_channel(ctx: Context<CloseChannel>) -> Result<()> {
        instructions::channel::handle_close_channel(ctx)
    }

    // Attestation: missed deliveries and Score inputs.

    pub fn report_miss(ctx: Context<ReportMiss>, tokens: u64, evidence: [u8; 32]) -> Result<()> {
        instructions::attest::handle_report_miss(ctx, tokens, evidence)
    }

    pub fn attest_provider(ctx: Context<AttestProvider>, input: AttestationInput) -> Result<()> {
        instructions::attest::handle_attest_provider(ctx, input)
    }

    pub fn attest_availability(ctx: Context<AttestAvailability>, availability_bps: u16, evidence: [u8; 32]) -> Result<()> {
        instructions::attest::handle_attest_availability(ctx, availability_bps, evidence)
    }

    // Resale board.

    pub fn list_resale(ctx: Context<ListResale>, listing_id: u64, qty: u64, price: u64) -> Result<()> {
        instructions::resale::handle_list_resale(ctx, listing_id, qty, price)
    }

    pub fn buy_resale(ctx: Context<BuyResale>, qty: u64, max_price: u64) -> Result<()> {
        instructions::resale::handle_buy_resale(ctx, qty, max_price)
    }

    pub fn cancel_resale(ctx: Context<CancelResale>) -> Result<()> {
        instructions::resale::handle_cancel_resale(ctx)
    }

    // Window-end settlement and slashing.

    pub fn settle_block(ctx: Context<SettleBlock>) -> Result<()> {
        instructions::settle::handle_settle_block(ctx)
    }

    pub fn claim_refund(ctx: Context<ClaimRefund>) -> Result<()> {
        instructions::settle::handle_claim_refund(ctx)
    }

    pub fn close_block(ctx: Context<CloseBlock>) -> Result<()> {
        instructions::settle::handle_close_block(ctx)
    }

    pub fn sweep_fees(ctx: Context<SweepFees>) -> Result<()> {
        instructions::settle::handle_sweep_fees(ctx)
    }

    pub fn redeem_expired(ctx: Context<RedeemExpired>, tokens: u64) -> Result<()> {
        instructions::settle::handle_redeem_expired(ctx, tokens)
    }
}
