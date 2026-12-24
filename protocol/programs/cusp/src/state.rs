//! Accounts. Units used everywhere:
//! - USDC amounts are base units (micro-USDC, 6 decimals);
//! - prices are micro-USDC per 1M tokens, so `$0.30 per 1M tokens` is `300_000`;
//! - fees and shares are basis points;
//! - a provider is identified by its authority key (the wallet that registered it), in every seed and leaf. That is
//!   the `provider` field of receipt v1 (`docs/spec.md` section 4).

use anchor_lang::prelude::*;

pub const BPS: u16 = 10_000;
/// Guard rails on what governance can set.
pub const MAX_FEE_BPS: u16 = 2_000;
pub const MAX_ROYALTY_CAP_BPS: u16 = 2_000;
/// Durations up to 400 days, so a 12-month unclaimed sweep fits.
pub const MAX_DURATION_SECS: i64 = 400 * 86_400;
pub const MAX_NAME: usize = 48;
pub const MAX_URI: usize = 128;
pub const MAX_SLUG: usize = 64;
pub const MAX_HF_REPO: usize = 96;
pub const MAX_QUANT: usize = 16;
/// Receipt keys a provider can hold at once (one per node, plus rotation slack).
pub const MAX_RECEIPT_KEYS: u8 = 8;
/// Attestor slots in the config.
pub const ATTESTORS: usize = 3;
/// Longest Merkle proof accepted: 2^32 leaves.
pub const MAX_PROOF: usize = 32;
/// Hourly receipt anchors and daily usage and score anchors.
pub const HOUR: i64 = 3_600;
pub const DAY: i64 = 86_400;
/// Developer-vault accrual ring: 13 buckets of `ceil(unclaimed_sweep_secs / 12)` each, so a bucket counts as aged
/// (sweepable) only once every accrual in it is at least `unclaimed_sweep_secs` old.
pub const RING: usize = 13;
pub const RING_PERIODS: i64 = 12;

/// Protocol parameters and roles. One per program, created once by the program's upgrade authority.
#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Governance key (a multisig vault before mainnet): parameters, roles, unpause, claim disputes.
    pub admin: Pubkey,
    /// Set by `propose_admin`; becomes admin once it signs `accept_admin`.
    pub pending_admin: Pubkey,
    /// CUSP's gateway operator: anchors receipt and usage roots, funds developer vaults, records leg-2 channels.
    pub operator: Pubkey,
    /// The verifier's keys: anchor score roots and set provider status. An unused slot is the default key.
    pub attestors: [Pubkey; ATTESTORS],
    /// Checks `cusp.json` in a model's Hugging Face repo and attests developer claims.
    pub claim_verifier: Pubkey,
    /// May pause the protocol. Only the admin unpauses.
    pub pauser: Pubkey,
    pub usdc_mint: Pubkey,
    /// CUSP fee on every request, in bps (shown on endpoint prices; collected off this program, in the hub).
    pub fee_bps: u16,
    /// Default model-developer share of every request, in bps, funded daily into developer vaults.
    pub dev_share_bps: u16,
    /// Most a claimed developer may add as a royalty, in bps.
    pub max_royalty_bps: u16,
    /// Smallest stake a provider must keep to stay listed.
    pub min_stake: u64,
    /// Wait between `request_unstake` and `withdraw_stake`.
    pub unbonding_secs: i64,
    /// Challenge window after a developer claim is attested; also the informational challenge window of anchors.
    pub claim_window_secs: i64,
    /// Accruals unclaimed this long may be swept into the open-weights pool.
    pub unclaimed_sweep_secs: i64,
    pub paused: bool,
    pub providers: u64,
    pub models: u64,
    pub bump: u8,
}

impl Config {
    pub const SEED: &'static [u8] = b"config";

    pub fn is_attestor(&self, key: &Pubkey) -> bool {
        *key != Pubkey::default() && self.attestors.contains(key)
    }

    pub fn is_operator(&self, key: &Pubkey) -> bool {
        *key != Pubkey::default() && *key == self.operator
    }

    pub fn is_claim_verifier(&self, key: &Pubkey) -> bool {
        *key != Pubkey::default() && *key == self.claim_verifier
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace, Default)]
pub enum ClaimState {
    /// Nobody has claimed the model; its vault accrues and ages toward the sweep.
    #[default]
    Unclaimed,
    /// The claim verifier attested a claim; it can be challenged until `challenge_until`.
    Pending,
    /// Someone challenged a pending claim; the admin resolves it in v1.
    Challenged,
    /// Final: `payout` withdraws from the vault.
    Claimed,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq, InitSpace, Default)]
pub struct ModelClaim {
    pub state: ClaimState,
    pub payout: Pubkey,
    pub royalty_bps: u16,
    /// When the claim was attested.
    pub claimed_at: i64,
    pub challenge_until: i64,
    /// sha256 of the signed `cusp.json` and the Hugging Face commit it was read at.
    pub evidence_hash: [u8; 32],
    pub challenger: Pubkey,
    pub challenge_hash: [u8; 32],
}

/// Licence classes, as the directory groups them.
pub const LICENCE_UNKNOWN: u8 = 0;
pub const LICENCE_PERMISSIVE: u8 = 1;
pub const LICENCE_OPEN_RESTRICTED: u8 = 2;
pub const LICENCE_NON_COMMERCIAL: u8 = 3;
pub const LICENCE_MAX: u8 = 3;

/// One model build, keyed by its manifest root (the Merkle root over every pinned file of a Hugging Face repo at a
/// commit), so renames never move money.
#[account]
#[derive(InitSpace)]
pub struct ModelEntry {
    pub manifest_root: [u8; 32],
    /// CUSP model id, `author/slug`, lowercase.
    #[max_len(MAX_SLUG)]
    pub slug: String,
    /// Hugging Face repo, `Org/Name`.
    #[max_len(MAX_HF_REPO)]
    pub hf_repo: String,
    /// Git commit of the repo the manifest was pinned at (20-byte sha1).
    pub hf_commit: [u8; 20],
    /// Root over the weight files only.
    pub weights_root: [u8; 32],
    pub licence_class: u8,
    #[max_len(MAX_QUANT)]
    pub quantization: String,
    /// The base build this one was quantized or derived from, or all zeros.
    pub base_manifest: [u8; 32],
    pub claim: ModelClaim,
    pub registered_by: Pubkey,
    pub registered_at: i64,
    pub bump: u8,
}

impl ModelEntry {
    pub const SEED: &'static [u8] = b"model";
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace, Default)]
pub struct Accrual {
    pub period: u64,
    pub amount: u64,
}

/// Escrow of the developer share for one model build. Its USDC sits in `vault`, a token account owned by this PDA.
#[account]
#[derive(InitSpace)]
pub struct DevVault {
    pub manifest_root: [u8; 32],
    pub vault: Pubkey,
    pub accrued: u64,
    pub withdrawn: u64,
    pub swept: u64,
    /// Accruals at least `unclaimed_sweep_secs` old and not yet swept.
    pub aged: u64,
    /// Bucket length of the accrual ring, fixed when the vault is created.
    pub bucket_secs: i64,
    pub ring: [Accrual; RING],
    /// Last usage epoch funded into this vault by `fund_dev_vaults`; each epoch funds a vault at most once.
    pub last_funded_epoch: u64,
    /// Last usage epoch paid into this vault from the open-weights pool; at most once per epoch too.
    pub last_pool_epoch: u64,
    pub bump: u8,
    pub vault_bump: u8,
}

impl DevVault {
    pub const SEED: &'static [u8] = b"devvault";
    pub const VAULT_SEED: &'static [u8] = b"devvault_usdc";

    pub fn bucket_for(unclaimed_sweep_secs: i64) -> i64 {
        // ceil, so 12 buckets always span at least the sweep window.
        ((unclaimed_sweep_secs + RING_PERIODS - 1) / RING_PERIODS).max(1)
    }

    pub fn period(&self, now: i64) -> u64 {
        (now.max(0) / self.bucket_secs) as u64
    }

    /// Unswept, unwithdrawn balance.
    pub fn balance(&self) -> u64 {
        self.accrued.saturating_sub(self.withdrawn).saturating_sub(self.swept)
    }

    /// Move every bucket that is now old enough into `aged`.
    pub fn age(&mut self, now: i64) {
        let p = self.period(now);
        for s in self.ring.iter_mut() {
            if s.amount > 0 && s.period + RING as u64 <= p {
                self.aged = self.aged.saturating_add(s.amount);
                s.amount = 0;
            }
        }
    }

    pub fn accrue(&mut self, now: i64, amount: u64) -> Option<()> {
        self.age(now);
        let p = self.period(now);
        let s = &mut self.ring[(p % RING as u64) as usize];
        if s.period != p {
            // A reused slot holds a period at least RING old: `age` has already moved it.
            self.aged = self.aged.checked_add(s.amount)?;
            *s = Accrual { period: p, amount: 0 };
        }
        s.amount = s.amount.checked_add(amount)?;
        self.accrued = self.accrued.checked_add(amount)?;
        Some(())
    }
}

/// The open-weights pool: unclaimed developer funds swept after `unclaimed_sweep_secs`, paid to claimed developers
/// in proportion to independent-buyer usage.
#[account]
#[derive(InitSpace)]
pub struct OpenWeightsPool {
    pub vault: Pubkey,
    pub received: u64,
    pub paid: u64,
    pub bump: u8,
    pub vault_bump: u8,
}

impl OpenWeightsPool {
    pub const SEED: &'static [u8] = b"pool";
    pub const VAULT_SEED: &'static [u8] = b"pool_usdc";
}

/// A mint providers may stake in besides the settlement mint (`Config.usdc_mint`): a 1:1 USD stablecoin with 6
/// decimals, such as Circle's USDC beside CUSP's devnet test USDC. A provider picks its stake mint at registration;
/// its stake vault keeps that mint for good.
#[account]
#[derive(InitSpace)]
pub struct StakeMint {
    pub mint: Pubkey,
    pub added_at: i64,
    pub bump: u8,
}

impl StakeMint {
    pub const SEED: &'static [u8] = b"stake_mint";
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace, Default)]
pub enum ProviderStatus {
    /// Staked and registered; admission has not passed yet.
    #[default]
    Registered,
    /// Passed admission; routed with a score gate and a spend cap.
    Probation,
    Active,
    /// Not routed. Set by an attestor after a deterministic fault or a failed audit.
    Suspended,
    /// Stake fell below the minimum through `request_unstake`; not routed.
    Exiting,
}

#[account]
#[derive(InitSpace)]
pub struct Provider {
    pub authority: Pubkey,
    #[max_len(MAX_NAME)]
    pub name: String,
    /// Where the node's `/.well-known/cusp-node.json` (or an equivalent manifest) is published.
    #[max_len(MAX_URI)]
    pub manifest_uri: String,
    pub manifest_hash: [u8; 32],
    pub status: ProviderStatus,
    /// sha256 of the attestor's published reason for the last status change.
    pub status_reason: [u8; 32],
    pub status_at: i64,
    /// Token account owned by this PDA holding `stake + unbonding_amount`.
    pub stake_vault: Pubkey,
    pub stake: u64,
    pub unbonding_amount: u64,
    /// When `unbonding_amount` becomes withdrawable.
    pub unbonding_at: i64,
    /// Optional 8004 agent asset mirroring this provider.
    pub agent_asset: Pubkey,
    /// The CUSP-funded leg-2 payment channel paying this provider, recorded by the operator.
    pub leg2_channel: Pubkey,
    pub receipt_keys: u8,
    pub offers: u16,
    pub registered_at: i64,
    pub bump: u8,
    pub vault_bump: u8,
}

impl Provider {
    pub const SEED: &'static [u8] = b"provider";
    pub const STAKE_SEED: &'static [u8] = b"stake";

    pub fn is_open(&self) -> bool {
        !matches!(self.status, ProviderStatus::Suspended | ProviderStatus::Exiting)
    }
}

/// One PDA per receipt key, so a key can sign receipts for only one provider.
#[account]
#[derive(InitSpace)]
pub struct ReceiptKey {
    /// The provider authority this key signs for.
    pub provider: Pubkey,
    pub key: Pubkey,
    pub added_at: i64,
    pub bump: u8,
}

impl ReceiptKey {
    pub const SEED: &'static [u8] = b"rkey";
}

/// Offer flags.
pub const OFFER_TOOLS: u32 = 1 << 0;
pub const OFFER_JSON: u32 = 1 << 1;
pub const OFFER_REASONING: u32 = 1 << 2;
pub const OFFER_STREAMING: u32 = 1 << 3;

/// A provider's posted prices for one model build. Every change bumps `version`, and the gateway bills at the
/// version the receipt names.
#[account]
#[derive(InitSpace)]
pub struct Offer {
    pub provider: Pubkey,
    pub manifest_root: [u8; 32],
    pub price_in: u64,
    pub price_out: u64,
    pub price_cached: u64,
    pub context_length: u32,
    pub max_output: u32,
    #[max_len(MAX_QUANT)]
    pub quantization: String,
    pub flags: u32,
    pub version: u32,
    pub active: bool,
    pub updated_at: i64,
    pub bump: u8,
}

impl Offer {
    pub const SEED: &'static [u8] = b"offer";
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum AnchorKind {
    /// Hourly root over receipt leaves; epoch = unix hour. Posted by the operator. Seed byte 0.
    Receipts,
    /// Daily root over per-model usage leaves; epoch = unix day. Posted by the operator. Seed byte 1.
    Usage,
    /// Daily root over score leaves; epoch = unix day. Posted by an attestor. Seed byte 2.
    Score,
}

impl AnchorKind {
    pub fn seed(self) -> u8 {
        match self {
            AnchorKind::Receipts => 0,
            AnchorKind::Usage => 1,
            AnchorKind::Score => 2,
        }
    }

    pub fn epoch_secs(self) -> i64 {
        match self {
            AnchorKind::Receipts => HOUR,
            AnchorKind::Usage | AnchorKind::Score => DAY,
        }
    }
}

/// An evidence root. Immutable once posted.
#[account]
#[derive(InitSpace)]
pub struct EpochAnchor {
    pub kind: AnchorKind,
    pub epoch: u64,
    pub root: [u8; 32],
    /// sha256 of the published leaf file.
    pub leaves_hash: [u8; 32],
    #[max_len(MAX_URI)]
    pub uri: String,
    pub count: u32,
    pub posted_at: i64,
    pub challenge_until: i64,
    pub poster: Pubkey,
    /// Usage anchors: total moved into developer vaults against this root.
    pub funded: u64,
    pub bump: u8,
}

impl EpochAnchor {
    pub const SEED: &'static [u8] = b"anchor";
}

/// The latest posted score of one provider for one model build.
#[account]
#[derive(InitSpace)]
pub struct ProviderModelStats {
    pub provider: Pubkey,
    pub manifest_root: [u8; 32],
    pub score_bps: u16,
    pub r_bps: u16,
    pub v_bps: u16,
    pub l_bps: u16,
    pub t_bps: u16,
    pub n_effective: u32,
    /// Score epoch (unix day) of these values.
    pub epoch: u64,
    /// Last epoch whose score was zero (the fault gate was closed).
    pub last_fault_epoch: u64,
    pub updates: u32,
    pub bump: u8,
}

impl ProviderModelStats {
    pub const SEED: &'static [u8] = b"stats";
}
