//! Accounts. Units used everywhere:
//! - claim tokens have 6 decimals and one base unit is one inference token, so one whole claim is 1M tokens;
//! - prices are micro-USDC per 1M tokens (USDC has 6 decimals), so `$0.30 per 1M tokens` is `300_000`;
//! - USDC amounts are base units (micro-USDC).

use anchor_lang::prelude::*;

pub const BPS: u64 = 10_000;
/// Inference tokens per priced unit: prices are quoted per 1M tokens.
pub const TOKENS_PER_PRICE_UNIT: u128 = 1_000_000;
pub const CLAIM_DECIMALS: u8 = 6;
/// Bids a block can hold. Commits are capped at this, so every reveal fits.
pub const MAX_BIDS: usize = 64;
/// Guard rails on what governance can set: fees at most 20%, durations at most 90 days.
pub const MAX_FEE_BPS: u16 = 2_000;
pub const MAX_DURATION_SECS: i64 = 90 * 86_400;
pub const MAX_NAME: usize = 48;
pub const MAX_ENDPOINT: usize = 128;
pub const MAX_MODEL_ID: usize = 64;

/// Protocol parameters. One per program, created once by the program's upgrade authority.
#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Governance key (a Squads multisig vault in production): parameters, roles, unpause, treasury.
    pub admin: Pubkey,
    /// Set by `propose_admin`; becomes admin once it signs `accept_admin`.
    pub pending_admin: Pubkey,
    /// May pause the protocol in an emergency (only the admin can unpause).
    pub guardian: Pubkey,
    pub usdc_mint: Pubkey,
    /// USDC token account owned by this config PDA: protocol fees, plus model developers' fees until claimed.
    pub treasury: Pubkey,
    /// The only owner treasury withdrawals can be paid to.
    pub fee_recipient: Pubkey,
    /// The verification service: reports missed deliveries, latency, uptime and spot checks.
    pub attestor: Pubkey,
    /// While set, new positions and settlement are halted; exits (refunds, withdrawals, closes) stay open.
    pub paused: bool,
    /// Smallest sealed-bid deposit, so the bid slots of a block cannot be filled for free.
    pub min_bid_deposit: u64,
    /// Developer fees held in the treasury until each developer claims them.
    pub dev_owed: u64,
    pub primary_fee_bps: u16,
    pub resale_fee_bps: u16,
    /// Share of sale proceeds released to the provider at clearing. The primary fee is paid out of it.
    pub advance_bps: u16,
    /// Bond the provider must lock, as a share of proceeds.
    pub bond_bps: u16,
    /// Penalty paid from the bond on missed tokens, as a share of their value at the clearing price.
    pub penalty_bps: u16,
    /// Upper bound on the share of fees a model's developer can receive.
    pub max_dev_share_bps: u16,
    pub min_provider_bond: u64,
    /// After a buyer asks to close a channel, how long the provider has to settle its last voucher.
    pub channel_dispute_secs: i64,
    /// After the delivery window ends, how long final vouchers and miss reports are accepted.
    pub settle_grace_secs: i64,
    /// After the reveal phase ends, how long anyone may clear before the block can be cancelled.
    pub clear_grace_secs: i64,
    pub providers: u64,
    pub blocks: u64,
    pub models: u64,
    pub fees_collected: u64,
    pub dev_fees_paid: u64,
    pub bump: u8,
    pub treasury_bump: u8,
}

impl Config {
    pub const SEED: &'static [u8] = b"config";
    pub const TREASURY_SEED: &'static [u8] = b"treasury";
}

/// A model anyone can register, with the reference weights hash spot checks compare against and the developer
/// address that receives a share of the fees its blocks generate.
#[account]
#[derive(InitSpace)]
pub struct ModelEntry {
    #[max_len(MAX_MODEL_ID)]
    pub model_id: String,
    pub weights_hash: [u8; 32],
    pub developer: Pubkey,
    pub dev_share_bps: u16,
    /// Set by the admin once the developer route is confirmed to belong to the model's developer. Unverified
    /// models pay no developer share, so registering someone else's model id earns nothing.
    pub verified: bool,
    /// Developer fees accrued and not yet claimed.
    pub dev_owed: u64,
    pub registrar: Pubkey,
    pub blocks: u32,
    pub tokens_sold: u64,
    pub tokens_delivered: u64,
    pub dev_earned: u64,
    pub registered_at: i64,
    pub bump: u8,
}

impl ModelEntry {
    pub const SEED: &'static [u8] = b"model";
}

/// A bonded inference provider. Registration is permissionless; the bond is the only gate.
#[account]
#[derive(InitSpace)]
pub struct Provider {
    pub authority: Pubkey,
    /// ed25519 key the provider node signs per-request receipts with.
    pub receipt_signer: Pubkey,
    #[max_len(MAX_NAME)]
    pub name: String,
    #[max_len(MAX_ENDPOINT)]
    pub endpoint: String,
    pub bond_vault: Pubkey,
    /// USDC currently in the bond vault. Sale proceeds are credited here too (pull payments) and leave through
    /// `withdraw_bond` once free.
    pub bond_total: u64,
    /// Lifetime USDC credited from sales: advances, releases and settlement.
    pub earned: u64,
    /// Part of the bond locked against live blocks.
    pub bond_locked: u64,
    pub bond_slashed: u64,
    pub next_block_id: u64,
    pub blocks_listed: u32,
    pub blocks_settled: u32,
    pub blocks_slashed: u32,
    pub blocks_cancelled: u32,
    // CUSP Score inputs.
    pub tokens_sold: u64,
    pub tokens_delivered: u64,
    pub tokens_missed: u64,
    pub tokens_expired: u64,
    pub vouchers_settled: u64,
    pub latency_ms_sum: u64,
    pub latency_samples: u64,
    pub latency_ms_max: u32,
    pub probes_ok: u64,
    pub probes_total: u64,
    pub spot_checks_passed: u32,
    pub spot_checks_failed: u32,
    /// Derived from the inputs above on every update; see `math::score_bps`.
    pub score_bps: u16,
    pub registered_at: i64,
    pub bump: u8,
    pub vault_bump: u8,
}

impl Provider {
    pub const SEED: &'static [u8] = b"provider";
    pub const BOND_SEED: &'static [u8] = b"bond";

    pub fn free_bond(&self) -> u64 {
        self.bond_total.saturating_sub(self.bond_locked)
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum BlockState {
    /// Commit phase until `commit_end`, reveal phase until `reveal_end`, then waiting to be cleared.
    Bidding,
    /// Claims minted to winners; redemption and resale run until `window_end`.
    Cleared,
    /// Window closed: misses refunded and penalised, the remainder paid out.
    Settled,
    /// Nothing sold, or never cleared in time. Bidders reclaim deposits.
    Cancelled,
}

/// One block of inference offered by a provider: a model, a token quantity, a delivery window and a throughput
/// floor. Its claim mint is the SPL token series buyers hold.
#[account]
#[derive(InitSpace)]
pub struct Block {
    pub provider: Pubkey,
    pub provider_authority: Pubkey,
    pub model: Pubkey,
    pub block_id: u64,
    pub claim_mint: Pubkey,
    /// USDC token account owned by this block PDA: bid deposits, then the 70% held against delivery.
    pub escrow: Pubkey,
    pub quantity: u64,
    pub reserve_price: u64,
    /// Minimum throughput the provider guarantees, tokens per minute.
    pub min_tpm: u64,
    /// Delivery month label, YYYYMM.
    pub delivery_month: u32,
    pub commit_end: i64,
    pub reveal_end: i64,
    pub window_start: i64,
    pub window_end: i64,
    // Protocol parameters at listing time: governance changes never apply to a live block.
    pub primary_fee_bps: u16,
    pub resale_fee_bps: u16,
    pub advance_bps: u16,
    pub bond_bps: u16,
    pub penalty_bps: u16,
    pub channel_dispute_secs: i64,
    pub settle_grace_secs: i64,
    pub clear_grace_secs: i64,
    pub state: BlockState,
    pub bids_committed: u32,
    pub bids_revealed: u32,
    pub bids_settled: u32,
    pub clearing_price: u64,
    pub sold: u64,
    pub proceeds: u64,
    /// Gross advance released at clearing, the primary fee included.
    pub advance_paid: u64,
    pub fee_paid: u64,
    pub escrow_released: u64,
    pub delivered: u64,
    pub missed: u64,
    pub expired: u64,
    pub bond_locked: u64,
    /// Bond the provider could not lock at clearing, even after its advance was credited.
    pub bond_shortfall: u64,
    pub bond_slashed: u64,
    /// USDC set aside at settlement for holders of missed tokens: refund at the clearing price plus penalty.
    pub refund_pool: u64,
    pub refund_part: u64,
    pub penalty_part: u64,
    pub refunds_paid: u64,
    pub resale_volume: u64,
    pub resale_usdc: u64,
    pub last_resale_price: u64,
    pub cleared_at: i64,
    pub settled_at: i64,
    // Open accounts that still need this block; it can only be closed once they are gone.
    pub open_channels: u32,
    pub open_listings: u32,
    pub refund_channels: u32,
    pub refunds_claimed: u32,
    pub bump: u8,
    pub mint_bump: u8,
    pub escrow_bump: u8,
}

impl Block {
    pub const SEED: &'static [u8] = b"block";
    pub const MINT_SEED: &'static [u8] = b"claim";
    pub const ESCROW_SEED: &'static [u8] = b"escrow";

    /// USDC held against delivery after the advance: proceeds minus the gross advance.
    pub fn escrow_total(&self) -> u64 {
        self.proceeds.saturating_sub(self.advance_paid)
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace, Debug)]
pub struct BookEntry {
    pub bidder: Pubkey,
    pub price: u64,
    pub qty: u64,
    pub alloc: u64,
}

/// Revealed bids of one block, in reveal order. Clearing writes each allocation back.
#[account]
#[derive(InitSpace)]
pub struct BidBook {
    pub block: Pubkey,
    #[max_len(MAX_BIDS)]
    pub entries: Vec<BookEntry>,
    pub bump: u8,
}

impl BidBook {
    pub const SEED: &'static [u8] = b"book";
}

/// A sealed bid: a commitment and a USDC deposit until revealed.
#[account]
#[derive(InitSpace)]
pub struct Bid {
    pub block: Pubkey,
    pub bidder: Pubkey,
    pub commitment: [u8; 32],
    pub deposit: u64,
    pub price: u64,
    pub qty: u64,
    pub revealed: bool,
    pub committed_at: i64,
    pub bump: u8,
}

impl Bid {
    pub const SEED: &'static [u8] = b"bid";
}

/// A unidirectional payment channel of claim tokens from a buyer to the block's provider. The buyer's signer key
/// signs cumulative vouchers off chain; anyone can settle the latest one, which burns that many claims and releases
/// escrow to the provider.
#[account]
#[derive(InitSpace)]
pub struct Channel {
    pub block: Pubkey,
    pub owner: Pubkey,
    /// Key that signs vouchers, often a session key held by the buyer's agent.
    pub signer: Pubkey,
    pub vault: Pubkey,
    pub deposited: u64,
    /// Cumulative tokens settled through vouchers.
    pub settled: u64,
    /// Tokens the verification service attested the provider failed to serve.
    pub missed: u64,
    pub refund_paid: bool,
    pub close_requested_at: i64,
    pub opened_at: i64,
    pub bump: u8,
    pub vault_bump: u8,
}

impl Channel {
    pub const SEED: &'static [u8] = b"channel";
    pub const VAULT_SEED: &'static [u8] = b"channel_vault";

    pub fn available(&self) -> u64 {
        self.deposited.saturating_sub(self.settled).saturating_sub(self.missed)
    }
}

/// An offer on the resale board: claim tokens held by the listing PDA at a fixed price.
#[account]
#[derive(InitSpace)]
pub struct Listing {
    pub block: Pubkey,
    pub seller: Pubkey,
    pub listing_id: u64,
    pub vault: Pubkey,
    pub price: u64,
    pub remaining: u64,
    pub sold: u64,
    pub listed_at: i64,
    pub bump: u8,
    pub vault_bump: u8,
}

impl Listing {
    pub const SEED: &'static [u8] = b"listing";
    pub const VAULT_SEED: &'static [u8] = b"listing_vault";
}
