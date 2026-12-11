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
