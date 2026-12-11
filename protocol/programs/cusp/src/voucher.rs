//! Payment-channel vouchers. A voucher is the buyer's signature over
//! `"CUSP-VOUCHER" || channel || cumulative_tokens (u64 LE)`. Settlement runs the ed25519 precompile on it in the
//! instruction just before `settle_channel`; the program reads that instruction back through the instructions
//! sysvar and checks it signed this exact message with the channel's signer key.

use anchor_lang::prelude::*;

use crate::error::CuspError;

pub const VOUCHER_DOMAIN: &[u8] = b"CUSP-VOUCHER";
const D: usize = VOUCHER_DOMAIN.len();
pub const VOUCHER_LEN: usize = D + 32 + 8;

pub fn voucher_message(channel: &Pubkey, cumulative: u64) -> [u8; VOUCHER_LEN] {
    let mut m = [0u8; VOUCHER_LEN];
    m[..D].copy_from_slice(VOUCHER_DOMAIN);
    m[D..D + 32].copy_from_slice(channel.as_ref());
    m[D + 32..].copy_from_slice(&cumulative.to_le_bytes());
    m
}

const HEADER: usize = 2;
const OFFSETS: usize = 14;
const SIG_LEN: usize = 64;
const PK_LEN: usize = 32;

fn u16_at(d: &[u8], at: usize) -> Result<usize> {
    let b = d.get(at..at + 2).ok_or(error!(CuspError::MissingSignature))?;
    Ok(u16::from_le_bytes([b[0], b[1]]) as usize)
}

/// Checks that the instruction right before the current one is an ed25519 precompile call verifying exactly one
/// signature by `signer` over `message`, with all of its data inside that instruction.
pub fn verify_prior_ed25519(ix_sysvar: &AccountInfo, signer: &Pubkey, message: &[u8]) -> Result<()> {
    let current = solana_instructions_sysvar::load_current_index_checked(ix_sysvar)? as usize;
    require!(current > 0, CuspError::MissingSignature);
    let ix = solana_instructions_sysvar::load_instruction_at_checked(current - 1, ix_sysvar)?;
    require!(ix.program_id == solana_sdk_ids::ed25519_program::ID, CuspError::MissingSignature);
    let d = &ix.data;
    require!(d.len() >= HEADER + OFFSETS && d[0] == 1, CuspError::MissingSignature);
    let sig_off = u16_at(d, 2)?;
    let sig_ix = u16_at(d, 4)?;
    let pk_off = u16_at(d, 6)?;
    let pk_ix = u16_at(d, 8)?;
    let msg_off = u16_at(d, 10)?;
    let msg_len = u16_at(d, 12)?;
    let msg_ix = u16_at(d, 14)?;
    // u16::MAX means "this instruction": the precompile checked data that is right here.
    require!(sig_ix == u16::MAX as usize && pk_ix == u16::MAX as usize && msg_ix == u16::MAX as usize, CuspError::MissingSignature);
    require!(d.len() >= sig_off + SIG_LEN, CuspError::MissingSignature);
    let pk = d.get(pk_off..pk_off + PK_LEN).ok_or(error!(CuspError::MissingSignature))?;
    require!(pk == signer.as_ref(), CuspError::WrongVoucherSigner);
    let m = d.get(msg_off..msg_off + msg_len).ok_or(error!(CuspError::MissingSignature))?;
    require!(m == message, CuspError::WrongVoucherMessage);
    Ok(())
}
