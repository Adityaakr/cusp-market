use anchor_lang::prelude::*;
use anchor_spl::token::{self, Token, TransferChecked};

use crate::{error::CuspError, state::Config};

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

/// Fails while the protocol is paused. Called by everything that brings in money, identities or claims; exits
/// (unstaking, closing offers, removing keys) and evidence (anchors, scores, status) keep working.
pub fn require_live(config: &Config) -> Result<()> {
    require!(!config.paused, CuspError::Paused);
    Ok(())
}

/// Mainnet USDC. Builds with the `mainnet` feature refuse any other mint at initialization.
pub const MAINNET_USDC: Pubkey = anchor_lang::pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

/// The settlement mint must have 6 decimals and, on a `mainnet` build, be USDC.
pub fn check_usdc_mint(mint: &Pubkey, decimals: u8) -> Result<()> {
    require!(decimals == 6, CuspError::InvalidMint);
    if cfg!(feature = "mainnet") {
        require_keys_eq!(*mint, MAINNET_USDC, CuspError::InvalidMint);
    }
    Ok(())
}

pub fn check_string(s: &str, max: usize) -> Result<()> {
    require!(!s.is_empty() && s.len() <= max, CuspError::InvalidString);
    Ok(())
}

pub fn check_optional_string(s: &str, max: usize) -> Result<()> {
    require!(s.len() <= max, CuspError::InvalidString);
    Ok(())
}

/// CUSP model ids: `author/slug`, lowercase ASCII letters, digits, `.`, `_` and `-`, one slash.
pub fn check_slug(s: &str) -> Result<()> {
    check_string(s, crate::state::MAX_SLUG).map_err(|_| error!(CuspError::InvalidSlug))?;
    let mut parts = s.split('/');
    let (a, b, rest) = (parts.next(), parts.next(), parts.next());
    let ok_part = |p: &str| !p.is_empty() && p.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'.' || c == b'_' || c == b'-');
    require!(rest.is_none() && a.is_some_and(ok_part) && b.is_some_and(ok_part), CuspError::InvalidSlug);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settlement_mint_rules() {
        assert!(check_usdc_mint(&MAINNET_USDC, 6).is_ok());
        assert!(check_usdc_mint(&MAINNET_USDC, 9).is_err(), "prices assume 6 decimals");
        let local = Pubkey::new_unique();
        assert_eq!(check_usdc_mint(&local, 6).is_ok(), !cfg!(feature = "mainnet"));
    }

    #[test]
    fn slugs() {
        for ok in ["qwen/qwen3-8b", "google/gemma-4-26b-a4b-it", "openai/gpt-oss-20b", "nous/hermes_4.5"] {
            assert!(check_slug(ok).is_ok(), "{ok}");
        }
        for bad in ["", "qwen", "Qwen/qwen3", "qwen/", "/x", "a/b/c", "a/b c"] {
            assert!(check_slug(bad).is_err(), "{bad}");
        }
    }
}
