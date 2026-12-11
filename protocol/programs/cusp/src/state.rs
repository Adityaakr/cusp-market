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
pub const MAX_MODEL_ID: usize = 64;
/// Receipt-signing keys a provider can register at once (one per node, plus rotation slack).
pub const MAX_RECEIPT_SIGNERS: usize = 8;
/// A pause lasts at most this long unless the admin renews it; the guardian cannot extend one.
pub const PAUSE_SECS: i64 = 72 * 3_600;
/// An emergency freeze lasts at most this long and cannot be renewed while it runs.
pub const FREEZE_SECS: i64 = 72 * 3_600;
/// Settlements signed by a managed (custodial) signer wait this long before escrow moves, so the guardian can
/// cancel them if the signer is compromised.
pub const MANAGED_LOCK_SECS: i64 = 24 * 3_600;
/// The window `max_settle_per_hour` is measured over.
pub const RATE_WINDOW_SECS: i64 = 3_600;

/// Protocol parameters. One per program, created once by the program's upgrade authority.
#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Governance key (a Squads multisig vault in production): parameters, roles, pause renewal, treasury.
    pub admin: Pubkey,
    /// Set by `propose_admin`; becomes admin once it signs `accept_admin`.
    pub pending_admin: Pubkey,
    /// May pause the protocol for up to `PAUSE_SECS`; cannot extend a pause, unpause or do anything else.
    pub guardian: Pubkey,
    /// Emergency role (a separate multisig quorum): freeze for up to `FREEZE_SECS`, unpause, unfreeze, and remove
    /// the guardian or the attestor. It cannot add roles, change parameters or move funds.
    pub emergency: Pubkey,
    pub usdc_mint: Pubkey,
    /// USDC token account owned by this config PDA: protocol fees, plus model developers' fees until claimed.
    pub treasury: Pubkey,
    /// The only owner treasury withdrawals can be paid to.
    pub fee_recipient: Pubkey,
    /// The verification service: reports missed deliveries, availability, latency, uptime and spot checks.
    /// A single key until the attestor set (P-7, decision K13) replaces it.
    pub attestor: Pubkey,
    /// Set by `set_paused(true)`. Only in force until `pause_expires_at`: a pause lapses by itself.
    pub paused: bool,
    pub pause_expires_at: i64,
    /// An emergency freeze is in force until this time. A freeze also halts exits.
    pub frozen_until: i64,
    /// Seconds the protocol has been halted (paused or frozen) in intervals already closed.
    pub halt_accum_secs: i64,
    /// Start of the halt interval still open, or 0. See `halted_secs`.
    pub halt_started_at: i64,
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
    /// Economics invariant (P-17): `bond_bps + primary_fee_bps >= advance_bps + bond_margin_bps`, so a provider that
    /// delivers nothing loses at least this share of proceeds once its misses are recorded.
    pub bond_margin_bps: u16,
    /// Economics invariant (P-17): a block's throughput floor over its window must cover this share of its
    /// quantity (`min_tpm x window minutes >= quantity x min_tpm_coverage_bps / 10_000`).
    pub min_tpm_coverage_bps: u16,
    /// Share of expired escrow a block pays its provider when the attestor has not measured its availability.
    pub default_availability_bps: u16,
    pub min_provider_bond: u64,
    /// After a buyer asks to close a channel, how long the provider has to settle its last voucher.
    pub channel_dispute_secs: i64,
    /// After the delivery window ends, how long final vouchers and miss reports are accepted.
    pub settle_grace_secs: i64,
    /// After the reveal phase ends, how long anyone may clear before the block can be cancelled.
    pub clear_grace_secs: i64,
    /// Most a halt can stop one block's or one channel's clock, in total.
    pub max_clock_stop_secs: i64,
    /// After settlement, how long holders of expired claims have to redeem their share of the withheld escrow.
    pub expiry_claim_secs: i64,
    pub providers: u64,
    /// Counters rolled up by `sweep_fees`, so per-trade instructions never write this account.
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

    pub fn is_paused(&self, now: i64) -> bool {
        self.paused && now < self.pause_expires_at
    }

    pub fn is_frozen(&self, now: i64) -> bool {
        now < self.frozen_until
    }

    /// When the current halt ends if nothing changes: the later of the pause's and the freeze's expiry.
    fn halt_end(&self) -> i64 {
        let pause_end = if self.paused { self.pause_expires_at } else { 0 };
        pause_end.max(self.frozen_until)
    }

    /// Total seconds the protocol has been halted up to `now`. Never decreases, and grows at most as fast as the
    /// clock, so `now - halted_secs(now)` never runs backwards: halts stop protocol clocks, they never reopen a
    /// deadline that has passed.
    pub fn halted_secs(&self, now: i64) -> i64 {
        let open = if self.halt_started_at > 0 { (now.min(self.halt_end()) - self.halt_started_at).max(0) } else { 0 };
        self.halt_accum_secs.saturating_add(open)
    }

    /// Close the open halt interval at `now`. Call before changing the pause or freeze, then `reopen_halt`.
    pub fn close_halt(&mut self, now: i64) {
        self.halt_accum_secs = self.halted_secs(now);
        self.halt_started_at = 0;
    }

    /// Open a halt interval at `now` if the protocol is halted after a change.
    pub fn reopen_halt(&mut self, now: i64) {
        if self.is_paused(now) || self.is_frozen(now) {
            self.halt_started_at = now;
        }
    }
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
    /// Counters below are rolled up from blocks by `sweep_fees`, so per-trade instructions never write this account.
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
    /// ed25519 keys the provider's nodes sign per-request receipts with; unused slots are the default key.
    pub receipt_signers: [Pubkey; MAX_RECEIPT_SIGNERS],
    /// ed25519 key the provider co-signs payout statements with.
    pub statement_signer: Pubkey,
    /// sha256 of the provider's manifest (endpoints, regions, models, receipt keys). The manifest and its endpoints
    /// live off chain; this hash is what binds them to the bonded provider.
    pub manifest_hash: [u8; 32],
    #[max_len(MAX_NAME)]
    pub name: String,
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

    pub fn has_receipt_signer(&self, key: &Pubkey) -> bool {
        *key != Pubkey::default() && self.receipt_signers.contains(key)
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
    pub max_clock_stop_secs: i64,
    pub expiry_claim_secs: i64,
    /// `config.halted_secs` when the block was listed. Halts after that stop this block's clock, up to
    /// `max_clock_stop_secs`; see `Block::clock`.
    pub halt_base: i64,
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
    // Fees accrue in this block's escrow and reach the treasury through `sweep_fees`, so trades never write the
    // shared config, model or treasury accounts.
    /// Protocol fees accrued (primary and resale), the developer share included.
    pub fees_accrued: u64,
    /// Part of `fees_accrued` owed to the model's developer.
    pub dev_fees_accrued: u64,
    pub fees_swept: u64,
    pub dev_fees_swept: u64,
    /// `sold` and `delivered` as last rolled up into the model's counters.
    pub synced_sold: u64,
    pub synced_delivered: u64,
    /// Whether this block is counted in the config's and the model's block counters yet.
    pub counted: bool,
    /// Share of expired escrow paid to the provider at settlement (P-17): the attestor's availability measurement,
    /// or the config default if it never attested one.
    pub availability_bps: u16,
    pub availability_attested: bool,
    /// Expired escrow withheld from the provider at settlement, for holders of expired claims to redeem.
    pub expiry_pool: u64,
    pub expiry_paid: u64,
    /// Expired claim tokens redeemed against the pool so far.
    pub expiry_redeemed: u64,
    /// Managed-signer settlements waiting out their lock; the block cannot settle while any remain.
    pub pending_settlements: u32,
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

    /// Seconds this block's clock has been stopped by halts since it was listed, capped.
    pub fn clock_stop(&self, config: &Config, now: i64) -> i64 {
        (config.halted_secs(now) - self.halt_base).clamp(0, self.max_clock_stop_secs)
    }

    /// The block's clock: wall time minus the time halts stopped it. Every deadline of the block (commit, reveal,
    /// clearing grace, delivery window, settlement grace) is compared against this, so a pause or freeze moves them
    /// all back by its length, up to `max_clock_stop_secs`. It never runs backwards.
    pub fn clock(&self, config: &Config, now: i64) -> i64 {
        now - self.clock_stop(config, now)
    }

    /// Fees and counters not yet moved out by `sweep_fees`.
    pub fn needs_sweep(&self) -> bool {
        self.fees_accrued != self.fees_swept || self.synced_sold != self.sold || self.synced_delivered != self.delivered || !self.counted
    }

    /// Expired escrow still unredeemed.
    pub fn expiry_unredeemed(&self) -> u64 {
        self.expiry_pool.saturating_sub(self.expiry_paid)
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
    /// Paid the bid account's rent (the bidder, or an app sponsoring it) and gets it back when the bid settles.
    pub rent_payer: Pubkey,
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

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum SignerMode {
    /// The buyer holds the voucher key (a wallet or an agent's session key). Settlements apply at once.
    SelfCustody,
    /// A service holds the voucher key for the buyer (an API-key account). Settlements wait `MANAGED_LOCK_SECS`
    /// before escrow moves, and the guardian can cancel them in that time.
    Managed,
}

/// Limits the owner puts on its voucher key. The owner can change them, or revoke the key, at any time.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct SignerPolicy {
    pub mode: SignerMode,
    /// Most tokens that can settle in one `RATE_WINDOW_SECS` window; 0 means no limit.
    pub max_settle_per_hour: u64,
    /// When non-zero, the key only signs vouchers that expire at or before this time.
    pub signer_expires_at: i64,
}

/// A unidirectional payment channel of claim tokens from a buyer to the block's provider. The buyer's signer key
/// signs cumulative vouchers off chain; anyone can settle the latest one, which burns that many claims and releases
/// escrow to the provider.
#[account]
#[derive(InitSpace)]
pub struct Channel {
    pub block: Pubkey,
    pub owner: Pubkey,
    /// Paid the channel's and its vault's rent and gets it back on close.
    pub rent_payer: Pubkey,
    /// Key that signs vouchers, often a session key held by the buyer's agent. The default key means revoked.
    pub signer: Pubkey,
    pub policy: SignerPolicy,
    pub vault: Pubkey,
    pub deposited: u64,
    /// Cumulative tokens settled through vouchers.
    pub settled: u64,
    /// Tokens the verification service attested the provider failed to serve.
    pub missed: u64,
    /// Managed channels: a settled voucher waiting out its lock (`pending_cumulative > settled` while one waits).
    pub pending_cumulative: u64,
    pub pending_since: i64,
    /// Rate limit bookkeeping for `policy.max_settle_per_hour`.
    pub rate_window_start: i64,
    pub rate_window_settled: u64,
    pub refund_paid: bool,
    pub close_requested_at: i64,
    /// `config.halted_secs` at the close request: halts after it freeze the dispute clock (see `dispute_over`).
    pub close_halt_base: i64,
    pub opened_at: i64,
    pub bump: u8,
    pub vault_bump: u8,
}

impl Channel {
    pub const SEED: &'static [u8] = b"channel";
    pub const VAULT_SEED: &'static [u8] = b"channel_vault";

    pub fn has_pending(&self) -> bool {
        self.pending_cumulative > self.settled
    }

    /// Settled tokens, counting a pending managed settlement as settled.
    pub fn committed(&self) -> u64 {
        self.settled.max(self.pending_cumulative)
    }

    pub fn available(&self) -> u64 {
        self.deposited.saturating_sub(self.committed()).saturating_sub(self.missed)
    }

    /// The dispute period after a close request is over: `dispute_secs` of the channel's clock, which halts stop
    /// (capped like the block's clock).
    pub fn dispute_over(&self, config: &Config, block: &Block, now: i64) -> bool {
        if self.close_requested_at == 0 {
            return false;
        }
        let stopped = (config.halted_secs(now) - self.close_halt_base).clamp(0, block.max_clock_stop_secs);
        now - stopped >= self.close_requested_at.saturating_add(block.channel_dispute_secs)
    }
}

/// An offer on the resale board: claim tokens held by the listing PDA at a fixed price.
#[account]
#[derive(InitSpace)]
pub struct Listing {
    pub block: Pubkey,
    pub seller: Pubkey,
    /// Paid the listing's and its vault's rent and gets it back on cancel.
    pub rent_payer: Pubkey,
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
