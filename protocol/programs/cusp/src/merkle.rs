//! Evidence Merkle trees (`docs/spec.md` section 8). Leaves are `sha256(0x00 ‖ leaf bytes)`, nodes are
//! `sha256(0x01 ‖ min(a, b) ‖ max(a, b))` (sorted pairs, so a proof is just the sibling hashes), and every integer
//! in a leaf is little-endian. The verifier, the gateway and the SDK build the same bytes; shared vectors live in
//! `protocol/programs/cusp/tests/vectors/merkle.json`.

use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;

pub const SCORE_DOMAIN: &[u8] = b"cusp.score.v1";
pub const RECEIPT_DOMAIN: &[u8] = b"cusp.rcpt.v1";
pub const USAGE_DOMAIN: &[u8] = b"cusp.usage.v1";

/// One score leaf: the verifier's daily score for (provider, model build).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScoreLeaf {
    /// Provider authority.
    pub provider: Pubkey,
    pub manifest_root: [u8; 32],
    pub score_bps: u16,
    pub r_bps: u16,
    pub v_bps: u16,
    pub l_bps: u16,
    pub t_bps: u16,
    pub n_effective: u32,
}

impl ScoreLeaf {
    /// `"cusp.score.v1" ‖ provider ‖ manifest_root ‖ epoch u64 ‖ score u16 ‖ r u16 ‖ v u16 ‖ l u16 ‖ t u16 ‖ n u32`.
    pub fn bytes(&self, epoch: u64) -> Vec<u8> {
        let mut b = Vec::with_capacity(SCORE_DOMAIN.len() + 32 + 32 + 8 + 10 + 4);
        b.extend_from_slice(SCORE_DOMAIN);
        b.extend_from_slice(self.provider.as_ref());
        b.extend_from_slice(&self.manifest_root);
        b.extend_from_slice(&epoch.to_le_bytes());
        for v in [self.score_bps, self.r_bps, self.v_bps, self.l_bps, self.t_bps] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.extend_from_slice(&self.n_effective.to_le_bytes());
        b
    }
}

/// `"cusp.rcpt.v1" ‖ receiptHash` (32 raw bytes, the sha256 of the receipt v1 message).
pub fn receipt_leaf(receipt_hash: &[u8; 32]) -> Vec<u8> {
    [RECEIPT_DOMAIN, receipt_hash.as_ref()].concat()
}

/// `"cusp.usage.v1" ‖ manifest_root ‖ epoch u64 ‖ amount u64`.
pub fn usage_leaf(manifest_root: &[u8; 32], epoch: u64, amount: u64) -> Vec<u8> {
    [USAGE_DOMAIN, manifest_root.as_ref(), &epoch.to_le_bytes(), &amount.to_le_bytes()].concat()
}

pub fn leaf_hash(leaf: &[u8]) -> [u8; 32] {
    hashv(&[&[0u8], leaf]).to_bytes()
}

pub fn node_hash(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    hashv(&[&[1u8], lo, hi]).to_bytes()
}

pub fn root_from_proof(leaf: &[u8], proof: &[[u8; 32]]) -> [u8; 32] {
    proof.iter().fold(leaf_hash(leaf), |h, s| node_hash(&h, s))
}

pub fn verify(root: &[u8; 32], leaf: &[u8], proof: &[[u8; 32]]) -> bool {
    root_from_proof(leaf, proof) == *root
}

/// Root over leaf hashes, pairing left to right and promoting an odd last node unchanged. Off-chain builders use the
/// same rule; the program itself only verifies proofs.
pub fn root(leaves: &[Vec<u8>]) -> [u8; 32] {
    if leaves.is_empty() {
        return [0u8; 32];
    }
    let mut level: Vec<[u8; 32]> = leaves.iter().map(|l| leaf_hash(l)).collect();
    while level.len() > 1 {
        level = level.chunks(2).map(|c| if c.len() == 2 { node_hash(&c[0], &c[1]) } else { c[0] }).collect();
    }
    level[0]
}

/// Proof for leaf `index` under `root`'s pairing rule.
pub fn proof(leaves: &[Vec<u8>], mut index: usize) -> Vec<[u8; 32]> {
    let mut level: Vec<[u8; 32]> = leaves.iter().map(|l| leaf_hash(l)).collect();
    let mut out = Vec::new();
    while level.len() > 1 {
        let sib = index ^ 1;
        if sib < level.len() {
            out.push(level[sib]);
        }
        level = level.chunks(2).map(|c| if c.len() == 2 { node_hash(&c[0], &c[1]) } else { c[0] }).collect();
        index /= 2;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proofs_verify_for_every_leaf_and_size() {
        for n in 1..=9usize {
            let leaves: Vec<Vec<u8>> = (0..n as u64).map(|i| usage_leaf(&[i as u8; 32], 20_000, i * 7)).collect();
            let r = root(&leaves);
            for i in 0..n {
                assert!(verify(&r, &leaves[i], &proof(&leaves, i)), "n={n} i={i}");
            }
            let mut forged = leaves[0].clone();
            *forged.last_mut().unwrap() ^= 1;
            assert!(!verify(&r, &forged, &proof(&leaves, 0)));
        }
    }

    #[test]
    fn score_leaf_layout() {
        let l = ScoreLeaf { provider: Pubkey::new_from_array([1; 32]), manifest_root: [2; 32], score_bps: 9572, r_bps: 1, v_bps: 2, l_bps: 3, t_bps: 4, n_effective: 5 };
        let b = l.bytes(20_000);
        assert_eq!(b.len(), 13 + 32 + 32 + 8 + 10 + 4);
        assert_eq!(&b[..13], b"cusp.score.v1");
        assert_eq!(&b[77..85], &20_000u64.to_le_bytes());
        assert_eq!(&b[85..87], &9572u16.to_le_bytes());
    }
}
