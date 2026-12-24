//! Events, emitted to the transaction log with `emit!`. Indexers (the `api/` chain sync) rebuild the directory from
//! these, or read the accounts directly.

use anchor_lang::prelude::*;

use crate::state::{AnchorKind, ClaimState, ProviderStatus};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Operator,
    /// Slot 0..3 of the attestor set.
    Attestor,
    ClaimVerifier,
    Pauser,
}

#[event]
pub struct ConfigUpdated {
    pub admin: Pubkey,
}

#[event]
pub struct UsdcMintSet {
    pub mint: Pubkey,
    pub pool_vault: Pubkey,
    pub by: Pubkey,
}

#[event]
pub struct StakeMintSet {
    pub mint: Pubkey,
    pub allowed: bool,
    pub by: Pubkey,
}

#[event]
pub struct RoleSet {
    pub role: Role,
    pub slot: u8,
    pub key: Pubkey,
    pub by: Pubkey,
}

#[event]
pub struct AdminProposed {
    pub admin: Pubkey,
    pub pending_admin: Pubkey,
}

#[event]
pub struct AdminAccepted {
    pub previous: Pubkey,
    pub admin: Pubkey,
}

#[event]
pub struct PauseSet {
    pub by: Pubkey,
    pub paused: bool,
}

#[event]
pub struct ModelRegistered {
    pub manifest_root: [u8; 32],
    pub slug: String,
    pub base_manifest: [u8; 32],
    pub registered_by: Pubkey,
}

#[event]
pub struct ModelUpdated {
    pub manifest_root: [u8; 32],
    pub slug: String,
    pub base_manifest: [u8; 32],
    pub by: Pubkey,
}

#[event]
pub struct ModelClaimChanged {
    pub manifest_root: [u8; 32],
    pub state: ClaimState,
    pub payout: Pubkey,
    pub royalty_bps: u16,
    pub challenge_until: i64,
    pub by: Pubkey,
}

#[event]
pub struct RoyaltyWithdrawn {
    pub manifest_root: [u8; 32],
    pub payout: Pubkey,
    pub destination: Pubkey,
    pub amount: u64,
}

#[event]
pub struct UnclaimedSwept {
    pub manifest_root: [u8; 32],
    pub amount: u64,
}

#[event]
pub struct ProviderRegistered {
    pub authority: Pubkey,
    pub name: String,
    pub stake: u64,
}

#[event]
pub struct ProviderUpdated {
    pub authority: Pubkey,
}

#[event]
pub struct ReceiptKeyAdded {
    pub provider: Pubkey,
    pub key: Pubkey,
}

#[event]
pub struct ReceiptKeyRemoved {
    pub provider: Pubkey,
    pub key: Pubkey,
}

#[event]
pub struct StakeChanged {
    pub provider: Pubkey,
    pub stake: u64,
    pub unbonding_amount: u64,
    pub unbonding_at: i64,
    pub status: ProviderStatus,
}

#[event]
pub struct ProviderStatusSet {
    pub provider: Pubkey,
    pub status: ProviderStatus,
    pub reason_hash: [u8; 32],
    pub by: Pubkey,
}

#[event]
pub struct Leg2ChannelSet {
    pub provider: Pubkey,
    pub channel: Pubkey,
}

#[event]
pub struct OfferUpserted {
    pub provider: Pubkey,
    pub manifest_root: [u8; 32],
    pub version: u32,
    pub price_in: u64,
    pub price_out: u64,
    pub price_cached: u64,
    pub active: bool,
}

#[event]
pub struct EpochAnchored {
    pub kind: AnchorKind,
    pub epoch: u64,
    pub root: [u8; 32],
    pub count: u32,
    pub poster: Pubkey,
}

#[event]
pub struct ScorePosted {
    pub provider: Pubkey,
    pub manifest_root: [u8; 32],
    pub epoch: u64,
    pub score_bps: u16,
}

#[event]
pub struct DevVaultsFunded {
    pub epoch: u64,
    pub total: u64,
    pub entries: u32,
    pub from_pool: bool,
}
