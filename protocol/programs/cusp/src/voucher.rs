//! Payment-channel vouchers. A voucher is the channel signer's ed25519 signature over a 50-byte message in the same
//! wire format as the Solana Foundation payment-channels program's voucher:
//!
//! `magic [0x56, 0x01] || channel (32 B) || cumulative u64 LE || expires_at i64 LE`
//!
//! `expires_at = 0` means the voucher does not expire. The channel address is a CUSP program PDA, so a CUSP voucher
//! can never verify for a channel of another program, and the same signing code serves both.
//!
//! Settlement runs the ed25519 precompile in the instruction just before `settle_channel` (one signature) or
//! `settle_batch` (one signature per voucher, in batch order); the program reads that instruction back through the
//! instructions sysvar and checks every entry strictly: all of its data must sit inside that same instruction.

use anchor_lang::prelude::*;

use crate::error::CuspError;

pub const VOUCHER_MAGIC: [u8; 2] = [0x56, 0x01];
pub const VOUCHER_LEN: usize = 2 + 32 + 8 + 8;

pub fn voucher_message(channel: &Pubkey, cumulative: u64, expires_at: i64) -> [u8; VOUCHER_LEN] {
    let mut m = [0u8; VOUCHER_LEN];
    m[..2].copy_from_slice(&VOUCHER_MAGIC);
    m[2..34].copy_from_slice(channel.as_ref());
    m[34..42].copy_from_slice(&cumulative.to_le_bytes());
    m[42..].copy_from_slice(&expires_at.to_le_bytes());
    m
}

const HEADER: usize = 2;
const OFFSETS: usize = 14;
const SIG_LEN: usize = 64;
const PK_LEN: usize = 32;

fn u16_at(d: &[u8], at: usize) -> Result<usize> {
    let b = d.get(at..at + 2).ok_or_else(|| error!(CuspError::MissingSignature))?;
    Ok(u16::from_le_bytes([b[0], b[1]]) as usize)
}

/// The ed25519 precompile instruction right before the current one, holding exactly `count` signatures.
pub struct SignedVouchers {
    data: Vec<u8>,
    count: usize,
}

impl SignedVouchers {
    pub fn load(ix_sysvar: &AccountInfo, count: usize) -> Result<SignedVouchers> {
        let current = solana_instructions_sysvar::load_current_index_checked(ix_sysvar)? as usize;
        require!(current > 0, CuspError::MissingSignature);
        let ix = solana_instructions_sysvar::load_instruction_at_checked(current - 1, ix_sysvar)?;
        require!(ix.program_id == solana_sdk_ids::ed25519_program::ID, CuspError::MissingSignature);
        let d = ix.data;
        require!(d.len() >= HEADER + OFFSETS * count.max(1), CuspError::MissingSignature);
        require!(d[0] as usize == count, if count == 1 { CuspError::MissingSignature } else { CuspError::BatchMismatch });
        Ok(SignedVouchers { data: d, count })
    }

    /// The public key and message of entry `i`. Every index field must be `u16::MAX` ("this instruction"), so the
    /// precompile checked exactly the bytes read here and not data planted in another instruction.
    pub fn entry(&self, i: usize) -> Result<(&[u8], &[u8])> {
        require!(i < self.count, CuspError::BatchMismatch);
        let d = &self.data;
        let o = HEADER + OFFSETS * i;
        let sig_off = u16_at(d, o)?;
        let sig_ix = u16_at(d, o + 2)?;
        let pk_off = u16_at(d, o + 4)?;
        let pk_ix = u16_at(d, o + 6)?;
        let msg_off = u16_at(d, o + 8)?;
        let msg_len = u16_at(d, o + 10)?;
        let msg_ix = u16_at(d, o + 12)?;
        let here = u16::MAX as usize;
        require!(sig_ix == here && pk_ix == here && msg_ix == here, CuspError::MissingSignature);
        require!(d.len() >= sig_off + SIG_LEN, CuspError::MissingSignature);
        let pk = d.get(pk_off..pk_off + PK_LEN).ok_or_else(|| error!(CuspError::MissingSignature))?;
        let m = d.get(msg_off..msg_off + msg_len).ok_or_else(|| error!(CuspError::MissingSignature))?;
        Ok((pk, m))
    }
}

/// Checks that the instruction right before the current one is an ed25519 precompile call verifying exactly one
/// signature by `signer` over `message`, with all of its data inside that instruction.
pub fn verify_prior_ed25519(ix_sysvar: &AccountInfo, signer: &Pubkey, message: &[u8]) -> Result<()> {
    let v = SignedVouchers::load(ix_sysvar, 1)?;
    let (pk, m) = v.entry(0)?;
    require!(pk == signer.as_ref(), CuspError::WrongVoucherSigner);
    require!(m == message, CuspError::WrongVoucherMessage);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foundation_wire_format() {
        let ch = Pubkey::new_from_array([3; 32]);
        let m = voucher_message(&ch, 0x0102, -1);
        assert_eq!(m.len(), 50, "the Foundation voucher is exactly 50 bytes");
        assert_eq!(&m[..2], &[0x56, 0x01]);
        assert_eq!(&m[2..34], ch.as_ref());
        assert_eq!(&m[34..42], &0x0102u64.to_le_bytes());
        assert_eq!(&m[42..], &(-1i64).to_le_bytes());
    }
}
