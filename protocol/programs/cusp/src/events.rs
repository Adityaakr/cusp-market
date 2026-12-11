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
    pub escrow_released: u64,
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
    pub dust_to_treasury: u64,
}
