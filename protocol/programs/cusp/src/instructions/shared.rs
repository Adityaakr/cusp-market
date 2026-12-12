use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, CloseAccount, MintTo, Token, TransferChecked};

/// Transfer signed by a wallet.
pub fn pay_from_user<'info>(
    token_program: &Program<'info, Token>,
    from: AccountInfo<'info>,
    mint: AccountInfo<'info>,
    decimals: u8,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    token::transfer_checked(CpiContext::new(token_program.key(), TransferChecked { from, mint, to, authority }), amount, decimals)
}

/// Transfer out of a token account owned by a program PDA.
#[allow(clippy::too_many_arguments)]
pub fn pay_from_pda<'info>(
    token_program: &Program<'info, Token>,
    from: AccountInfo<'info>,
    mint: AccountInfo<'info>,
    decimals: u8,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    seeds: &[&[&[u8]]],
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    token::transfer_checked(CpiContext::new_with_signer(token_program.key(), TransferChecked { from, mint, to, authority }, seeds), amount, decimals)
}

pub fn mint_claims<'info>(
    token_program: &Program<'info, Token>,
    mint: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    seeds: &[&[&[u8]]],
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    token::mint_to(CpiContext::new_with_signer(token_program.key(), MintTo { mint, to, authority }, seeds), amount)
}

pub fn burn_from_pda<'info>(
    token_program: &Program<'info, Token>,
    mint: AccountInfo<'info>,
    from: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    seeds: &[&[&[u8]]],
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    token::burn(CpiContext::new_with_signer(token_program.key(), Burn { mint, from, authority }, seeds), amount)
}

pub fn close_pda_token_account<'info>(
    token_program: &Program<'info, Token>,
    account: AccountInfo<'info>,
    destination: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    seeds: &[&[&[u8]]],
) -> Result<()> {
    token::close_account(CpiContext::new_with_signer(token_program.key(), CloseAccount { account, destination, authority }, seeds))
}

/// Fails while the protocol is paused or frozen. Called by every instruction that opens a position or moves escrow
/// forward; exits (refunds, withdrawals of free bond, closing channels and listings) call `require_not_frozen`.
pub fn require_live(config: &crate::state::Config, now: i64) -> Result<()> {
    require_not_frozen(config, now)?;
    require!(!config.is_paused(now), crate::error::CuspError::Paused);
    Ok(())
}

/// Fails during an emergency freeze, which halts exits too. A pause never blocks exits.
pub fn require_not_frozen(config: &crate::state::Config, now: i64) -> Result<()> {
    require!(!config.is_frozen(now), crate::error::CuspError::Frozen);
    Ok(())
}

/// Mainnet USDC. Builds with the `mainnet` feature refuse any other mint at initialization.
pub const MAINNET_USDC: Pubkey = anchor_lang::pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

/// The settlement mint must have 6 decimals (prices and claims assume it) and, on a `mainnet` build, be USDC.
pub fn check_usdc_mint(mint: &Pubkey, decimals: u8) -> Result<()> {
    require!(decimals == 6, crate::error::CuspError::InvalidMint);
    if cfg!(feature = "mainnet") {
        require_keys_eq!(*mint, MAINNET_USDC, crate::error::CuspError::InvalidMint);
    }
    Ok(())
}

/// Pull payments: the provider's proceeds are credited to its own vault (the bond vault), never pushed to an
/// account the provider controls, so a closed or frozen wallet account cannot block clearing or settlement.
/// Credited USDC is free bond: withdrawable with `withdraw_bond`, or usable to back new blocks.
#[allow(clippy::too_many_arguments)]
pub fn credit_provider<'info>(
    token_program: &Program<'info, Token>,
    escrow: AccountInfo<'info>,
    mint: AccountInfo<'info>,
    decimals: u8,
    bond_vault: AccountInfo<'info>,
    block: AccountInfo<'info>,
    seeds: &[&[&[u8]]],
    provider: &mut crate::state::Provider,
    amount: u64,
) -> Result<()> {
    pay_from_pda(token_program, escrow, mint, decimals, bond_vault, block, seeds, amount)?;
    provider.bond_total = provider.bond_total.checked_add(amount).ok_or(crate::error::CuspError::Overflow)?;
    provider.earned = provider.earned.checked_add(amount).ok_or(crate::error::CuspError::Overflow)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settlement_mint_rules() {
        assert!(check_usdc_mint(&MAINNET_USDC, 6).is_ok());
        assert!(check_usdc_mint(&MAINNET_USDC, 9).is_err(), "prices and claims assume 6 decimals");
        // A local test mint is accepted on default builds and refused on `mainnet` builds.
        let local = Pubkey::new_unique();
        assert_eq!(check_usdc_mint(&local, 6).is_ok(), !cfg!(feature = "mainnet"));
    }
}
