use anchor_lang::prelude::*;

#[error_code]
pub enum CuspError {
    #[msg("A basis-point parameter is out of range")]
    InvalidBps,
    #[msg("The advance must be at least the primary fee, since the fee is paid out of it")]
    AdvanceBelowFee,
    #[msg("A duration parameter is negative or longer than the protocol allows")]
    InvalidDuration,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("String is too long")]
    StringTooLong,
    #[msg("Model id hash does not match the model id")]
    ModelHashMismatch,
    #[msg("Developer share exceeds the protocol maximum")]
    DevShareTooHigh,
    #[msg("Bond is below the protocol minimum")]
    BondTooSmall,
    #[msg("Not enough free bond for this block")]
    InsufficientBond,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Block id must equal the provider's next block id")]
    WrongBlockId,
    #[msg("Block schedule must satisfy now < commit_end < reveal_end <= window_start < window_end")]
    InvalidSchedule,
    #[msg("The block is not in the required state")]
    WrongBlockState,
    #[msg("The commit phase has ended")]
    CommitClosed,
    #[msg("Too many bids on this block")]
    TooManyBids,
    #[msg("The reveal phase has not started")]
    RevealNotOpen,
    #[msg("The reveal phase has ended")]
    RevealClosed,
    #[msg("The bid is already revealed")]
    AlreadyRevealed,
    #[msg("Revealed price, quantity and salt do not match the commitment")]
    CommitmentMismatch,
    #[msg("Bid price is below the reserve")]
    BelowReserve,
    #[msg("Bid quantity is zero or larger than the block")]
    InvalidQuantity,
    #[msg("Deposit does not cover the revealed bid")]
    InsufficientDeposit,
    #[msg("The reveal phase has not ended")]
    AuctionNotOver,
    #[msg("The clearing deadline has passed; cancel the block instead")]
    ClearDeadlinePassed,
    #[msg("The block cannot be cancelled now")]
    CannotCancel,
    #[msg("The delivery window has ended")]
    WindowClosed,
    #[msg("The delivery window has not started")]
    WindowNotOpen,
    #[msg("The settlement grace period has not ended")]
    WindowNotOver,
    #[msg("The settlement grace period has ended")]
    GraceOver,
    #[msg("The channel is closing")]
    ChannelClosing,
    #[msg("Voucher is not newer than the last settled voucher")]
    VoucherNotNewer,
    #[msg("Voucher exceeds the channel's deposit")]
    VoucherExceedsDeposit,
    #[msg("Missing or malformed ed25519 signature instruction for the voucher")]
    MissingSignature,
    #[msg("The voucher was not signed by the channel signer")]
    WrongVoucherSigner,
    #[msg("The signed message is not this voucher")]
    WrongVoucherMessage,
    #[msg("The channel cannot be closed yet")]
    ChannelNotClosable,
    #[msg("Settle the missed-delivery refund before closing")]
    RefundPending,
    #[msg("Nothing to refund on this channel")]
    NothingToRefund,
    #[msg("Refund already paid")]
    RefundAlreadyPaid,
    #[msg("Miss report exceeds the channel's unserved balance")]
    MissExceedsBalance,
    #[msg("Listing has fewer tokens than requested")]
    ListingTooSmall,
    #[msg("Listing price is above the buyer's limit")]
    PriceAboveLimit,
    #[msg("Account does not match the expected address")]
    WrongAccount,
    #[msg("Probe or spot check counts are inconsistent")]
    InvalidAttestation,
    #[msg("Only the program's upgrade authority can initialize the protocol")]
    NotUpgradeAuthority,
    #[msg("The USDC mint is not the expected mint")]
    InvalidMint,
    #[msg("The protocol is paused")]
    Paused,
    #[msg("Only the admin can do this")]
    NotAdmin,
    #[msg("No admin transfer is pending for this key")]
    NotPendingAdmin,
    #[msg("A fee is above the protocol's hard cap")]
    FeeTooHigh,
    #[msg("Deposit is below the minimum bid deposit")]
    DepositBelowMinimum,
    #[msg("Withdrawal would take developer fees still owed")]
    TreasuryReserved,
    #[msg("Nothing to claim")]
    NothingToClaim,
    #[msg("The block still has open bids, channels, listings or unclaimed refunds")]
    BlockNotClosable,
    #[msg("The protocol is frozen")]
    Frozen,
    #[msg("A pause is already in force; only the admin can renew it")]
    PauseActive,
    #[msg("A freeze is already in force and cannot be renewed")]
    FreezeActive,
    #[msg("Only the emergency role can do this")]
    NotEmergency,
    #[msg("Only the guardian or the admin can do this")]
    NotGuardian,
    #[msg("Bond must cover the advance net of the primary fee plus the margin (bond + fee >= advance + margin)")]
    BondBelowAdvance,
    #[msg("Penalty plus primary fee must reach the bond margin (penalty + fee >= margin)")]
    PenaltyBelowMargin,
    #[msg("The throughput floor over the delivery window does not cover the block's quantity")]
    ThroughputFloorTooLow,
    #[msg("The voucher has expired")]
    VoucherExpired,
    #[msg("The channel's voucher signer has been revoked")]
    SignerRevoked,
    #[msg("The voucher expires after the signer's own expiry")]
    VoucherOutlivesSigner,
    #[msg("Settling this voucher would exceed the channel's hourly limit")]
    RateLimited,
    #[msg("A managed settlement is still waiting out its lock")]
    SettlementPending,
    #[msg("No managed settlement is pending on this channel")]
    NoPendingSettlement,
    #[msg("The managed settlement is still locked")]
    SettlementLocked,
    #[msg("The batch does not match its signature instruction")]
    BatchMismatch,
    #[msg("A batch must hold between 1 and the maximum number of vouchers")]
    BatchSize,
    #[msg("Too many receipt signers")]
    TooManySigners,
    #[msg("Fees or counters still need sweep_fees")]
    FeesNotSwept,
    #[msg("Expired claims can still be redeemed")]
    ExpiryClaimOpen,
    #[msg("Nothing to redeem: no expired escrow was withheld")]
    NothingToRedeem,
    #[msg("Redemption exceeds the expired tokens left")]
    RedeemExceedsExpired,
}
