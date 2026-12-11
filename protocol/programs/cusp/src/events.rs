use anchor_lang::prelude::*;

#[event]
pub struct ModelRegistered {
    pub model: Pubkey,
    pub model_id: String,
    pub developer: Pubkey,
    pub dev_share_bps: u16,
}

#[event]
pub struct ProviderRegistered {
    pub provider: Pubkey,
    pub authority: Pubkey,
    pub bond: u64,
}

#[event]
pub struct BondChanged {
    pub provider: Pubkey,
    pub bond_total: u64,
    pub bond_locked: u64,
}

#[event]
pub struct BlockListed {
    pub block: Pubkey,
    pub provider: Pubkey,
    pub model: Pubkey,
    pub quantity: u64,
    pub reserve_price: u64,
    pub delivery_month: u32,
    pub window_end: i64,
}

#[event]
pub struct BidCommitted {
    pub block: Pubkey,
    pub bidder: Pubkey,
    pub deposit: u64,
}

#[event]
pub struct BidRevealed {
    pub block: Pubkey,
    pub bidder: Pubkey,
    pub price: u64,
    pub qty: u64,
}

/// One point on the CUSP Curve: a primary clearing price for a model and delivery month.
#[event]
pub struct AuctionCleared {
    pub block: Pubkey,
    pub model: Pubkey,
    pub delivery_month: u32,
    pub clearing_price: u64,
    pub sold: u64,
    pub proceeds: u64,
    pub advance_to_provider: u64,
    pub fee: u64,
    pub dev_fee: u64,
}

#[event]
pub struct BidSettled {
    pub block: Pubkey,
    pub bidder: Pubkey,
    pub claims: u64,
    pub paid: u64,
    pub refunded: u64,
}

#[event]
pub struct BlockCancelled {
    pub block: Pubkey,
}

#[event]
pub struct ChannelOpened {
    pub channel: Pubkey,
    pub block: Pubkey,
    pub owner: Pubkey,
    pub signer: Pubkey,
    pub deposited: u64,
}

#[event]
pub struct VoucherSettled {
    pub channel: Pubkey,
    pub block: Pubkey,
    pub cumulative: u64,
    pub delivered: u64,
}

/// What `settle_batch` did with one of its entries that was admitted.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum BatchOutcome {
    /// Self-custody: settled now; `delivered` tokens burned (with any matured managed settlement).
    Settled { delivered: u64 },
    /// Managed: accepted and locked until `unlocks_at`.
    Queued { unlocks_at: i64 },
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct BatchEntry {
    pub channel: Pubkey,
    pub cumulative: u64,
    pub outcome: BatchOutcome,
}

/// One per `settle_batch`: every admitted entry, in batch order, and what the batch released. Entries that were
/// skipped each have a `VoucherSkipped` event instead. One event for the whole batch keeps the program inside its
/// heap: every event is a CPI, and a CPI per entry runs a 16-voucher batch out of memory.
#[event]
pub struct BatchSettled {
    pub block: Pubkey,
    pub entries: Vec<BatchEntry>,
    pub delivered: u64,
    pub released: u64,
}

/// Once per settlement instruction: tokens newly delivered on the block and the escrow that released.
#[event]
pub struct EscrowReleased {
    pub block: Pubkey,
    pub delivered: u64,
    pub released: u64,
}

#[event]
pub struct MissReported {
    pub channel: Pubkey,
    pub block: Pubkey,
    pub provider: Pubkey,
    pub tokens: u64,
    pub evidence: [u8; 32],
}

#[event]
pub struct ProviderAttested {
    pub provider: Pubkey,
    pub latency_samples: u32,
    pub probes_ok: u32,
    pub probes_total: u32,
    pub spot_passed: u32,
    pub spot_failed: u32,
    pub score_bps: u16,
    pub evidence: [u8; 32],
}

#[event]
pub struct ChannelClosed {
    pub channel: Pubkey,
    pub returned: u64,
    pub burned: u64,
}

#[event]
pub struct ResaleListed {
    pub listing: Pubkey,
    pub block: Pubkey,
    pub seller: Pubkey,
    pub qty: u64,
    pub price: u64,
}

/// One point on the CUSP Curve: a resale trade.
#[event]
pub struct ResaleFilled {
    pub listing: Pubkey,
    pub block: Pubkey,
    pub buyer: Pubkey,
    pub seller: Pubkey,
    pub qty: u64,
    pub price: u64,
    pub cost: u64,
    pub fee: u64,
    pub dev_fee: u64,
}

#[event]
pub struct BlockSettled {
    pub block: Pubkey,
    pub provider: Pubkey,
    pub delivered: u64,
    pub missed: u64,
    pub expired: u64,
    pub slashed: u64,
    pub refund_pool: u64,
    pub paid_to_provider: u64,
    /// Expired escrow withheld for holders of expired claims (availability below 100%).
    pub expiry_pool: u64,
}

#[event]
pub struct RefundClaimed {
    pub channel: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
}

#[event]
pub struct ConfigUpdated {
    pub admin: Pubkey,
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
    pub expires_at: i64,
}

#[event]
pub struct TreasuryWithdrawn {
    pub destination: Pubkey,
    pub amount: u64,
}

#[event]
pub struct ModelVerified {
    pub model: Pubkey,
    pub verified: bool,
}

#[event]
pub struct DevFeesClaimed {
    pub model: Pubkey,
    pub developer: Pubkey,
    pub amount: u64,
}

#[event]
pub struct BlockClosed {
    pub block: Pubkey,
    /// Rounding dust plus any expired escrow left unredeemed after the claim period.
    pub dust_to_treasury: u64,
}

#[event]
pub struct ChannelFunded {
    pub channel: Pubkey,
    pub amount: u64,
    pub deposited: u64,
}

/// A buyer asked to close a channel: the provider has the dispute period to settle its latest voucher.
#[event]
pub struct CloseRequested {
    pub channel: Pubkey,
    pub block: Pubkey,
    pub requested_at: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum SkipReason {
    /// The channel account is gone (closed) or not a channel.
    ChannelClosed,
    /// Not newer than what is already settled or pending.
    NotNewer,
    ExceedsDeposit,
    Expired,
    SignerRevoked,
    /// The channel's signer changed since the voucher was signed.
    WrongSigner,
    OutlivesSigner,
    RateLimited,
    SettlementPending,
    /// The protocol is paused and the channel has no close pending.
    Paused,
}

/// A voucher in a `settle_batch` was skipped rather than failing the whole batch.
#[event]
pub struct VoucherSkipped {
    pub channel: Pubkey,
    pub cumulative: u64,
    pub reason: SkipReason,
}

/// A managed-signer voucher was accepted and is waiting out its lock.
#[event]
pub struct SettlementQueued {
    pub channel: Pubkey,
    pub block: Pubkey,
    pub cumulative: u64,
    pub unlocks_at: i64,
}

#[event]
pub struct SettlementCancelled {
    pub channel: Pubkey,
    pub cumulative: u64,
    pub by: Pubkey,
}

#[event]
pub struct SignerChanged {
    pub channel: Pubkey,
    pub signer: Pubkey,
    pub policy: crate::state::SignerPolicy,
}

#[event]
pub struct FeesSwept {
    pub block: Pubkey,
    pub model: Pubkey,
    pub fees: u64,
    pub dev_fees: u64,
}

#[event]
pub struct AvailabilityAttested {
    pub block: Pubkey,
    pub availability_bps: u16,
    pub evidence: [u8; 32],
}

#[event]
pub struct ExpiryRedeemed {
    pub block: Pubkey,
    pub holder: Pubkey,
    pub tokens: u64,
    pub amount: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Role {
    Guardian,
    Attestor,
    FeeRecipient,
    Emergency,
}

#[event]
pub struct RoleSet {
    pub role: Role,
    pub key: Pubkey,
    pub by: Pubkey,
}

#[event]
pub struct FreezeSet {
    pub by: Pubkey,
    pub frozen_until: i64,
}

#[event]
pub struct ProviderUpdated {
    pub provider: Pubkey,
    pub manifest_hash: [u8; 32],
    pub statement_signer: Pubkey,
}
