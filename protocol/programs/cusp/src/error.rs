use anchor_lang::prelude::*;

#[error_code]
pub enum CuspError {
    #[msg("A basis-point parameter is out of range")]
    InvalidBps,
    #[msg("A fee or share is above the protocol cap")]
    FeeTooHigh,
    #[msg("A duration parameter is negative or longer than the protocol allows")]
    InvalidDuration,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("String is empty or too long")]
    InvalidString,
    #[msg("Model id must be lowercase author/slug")]
    InvalidSlug,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Account does not match the expected one")]
    WrongAccount,
    #[msg("The settlement mint can change only before any provider, model or pool money exists")]
    MintInUse,
    #[msg("The settlement mint must have 6 decimals and match the config")]
    InvalidMint,
    #[msg("Only the program's upgrade authority can initialize the config")]
    NotUpgradeAuthority,
    #[msg("Only the admin can do this")]
    NotAdmin,
    #[msg("Only the pending admin can accept")]
    NotPendingAdmin,
    #[msg("Only the admin or the pauser can pause")]
    NotPauser,
    #[msg("Only the operator can do this")]
    NotOperator,
    #[msg("Only an attestor can do this")]
    NotAttestor,
    #[msg("Only the claim verifier can do this")]
    NotClaimVerifier,
    #[msg("Only the provider authority can do this")]
    NotProvider,
    #[msg("Only the claimed payout key can do this")]
    NotPayout,
    #[msg("Role slot out of range")]
    InvalidRoleSlot,
    #[msg("The protocol is paused")]
    Paused,
    #[msg("Stake is below the protocol minimum")]
    StakeTooSmall,
    #[msg("Not enough stake")]
    InsufficientStake,
    #[msg("Nothing is unbonding")]
    NothingUnbonding,
    #[msg("The unbonding period has not ended")]
    StillUnbonding,
    #[msg("The provider already holds the most receipt keys allowed")]
    TooManyReceiptKeys,
    #[msg("The provider is suspended or exiting")]
    ProviderClosed,
    #[msg("Attestors cannot set this status")]
    InvalidStatus,
    #[msg("Offer terms are invalid")]
    InvalidOffer,
    #[msg("The offer is already closed")]
    OfferClosed,
    #[msg("Licence class out of range")]
    InvalidLicence,
    #[msg("The model's claim is not in the required state")]
    WrongClaimState,
    #[msg("Royalty is above the configured maximum")]
    RoyaltyTooHigh,
    #[msg("The claim challenge window has not ended")]
    ChallengeWindowOpen,
    #[msg("The claim challenge window has ended")]
    ChallengeWindowClosed,
    #[msg("Nothing to sweep yet")]
    NothingToSweep,
    #[msg("Not enough in the vault")]
    InsufficientVault,
    #[msg("The epoch has not ended yet")]
    EpochNotOver,
    #[msg("Merkle proof does not match the anchored root")]
    InvalidProof,
    #[msg("Merkle proof is too long")]
    ProofTooLong,
    #[msg("A score component is above 10000 bps")]
    InvalidScore,
    #[msg("A newer score is already posted")]
    StaleScore,
    #[msg("Anchor kind does not match")]
    WrongAnchorKind,
    #[msg("Entries do not sum to the declared total")]
    TotalMismatch,
    #[msg("Every entry needs its vault accounts, in order")]
    EntryAccountsMismatch,
    #[msg("This vault is already funded for this epoch")]
    AlreadyFunded,
    #[msg("Too many entries")]
    TooManyEntries,
    #[msg("Pool payouts go only to claimed models")]
    NotClaimed,
    #[msg("No ed25519 signature instruction precedes this one")]
    MissingSignature,
    #[msg("Signature count does not match")]
    BatchMismatch,
    #[msg("Signature is by the wrong key")]
    WrongSigner,
    #[msg("Signed message does not match")]
    WrongMessage,
}
