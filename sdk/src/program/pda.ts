/**
 * Program-derived addresses of program v2, mirroring `protocol/programs/cusp/src/state.rs`. A provider is its
 * authority key in every seed.
 */
import { PublicKey } from "@solana/web3.js";

import { ANCHOR_KIND_SEED, BPF_LOADER_UPGRADEABLE, CUSP_V2_PROGRAM_ID, SEEDS, type AnchorKind } from "./constants";

const enc = (s: string) => new TextEncoder().encode(s);

export function u64le(n: bigint | number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
}

/** A 32-byte manifest root from hex or bytes. */
export function rootBytes(root: string | Uint8Array): Uint8Array {
  if (typeof root !== "string") {
    if (root.length !== 32) throw new Error("manifest root must be 32 bytes");
    return root;
  }
  if (!/^[0-9a-fA-F]{64}$/.test(root)) throw new Error(`manifest root must be 64 hex characters: ${root}`);
  return Uint8Array.from(root.match(/../g)!.map((h) => parseInt(h, 16)));
}

export class CuspV2Pdas {
  constructor(readonly programId: PublicKey = CUSP_V2_PROGRAM_ID) {}

  private find(seeds: Uint8Array[]): PublicKey {
    return PublicKey.findProgramAddressSync(seeds, this.programId)[0];
  }

  config() {
    return this.find([enc(SEEDS.config)]);
  }
  pool() {
    return this.find([enc(SEEDS.pool)]);
  }
  /** The pool's vault: `["pool_usdc"]` for the mint `init_config` set, `["pool_usdc", mint]` after `set_usdc_mint`. */
  poolUsdc(mint?: PublicKey) {
    return this.find(mint ? [enc(SEEDS.poolUsdc), mint.toBytes()] : [enc(SEEDS.poolUsdc)]);
  }
  programData() {
    return PublicKey.findProgramAddressSync([this.programId.toBytes()], BPF_LOADER_UPGRADEABLE)[0];
  }
  model(root: string | Uint8Array) {
    return this.find([enc(SEEDS.model), rootBytes(root)]);
  }
  devVault(root: string | Uint8Array) {
    return this.find([enc(SEEDS.devVault), rootBytes(root)]);
  }
  devVaultUsdc(root: string | Uint8Array) {
    return this.find([enc(SEEDS.devVaultUsdc), rootBytes(root)]);
  }
  provider(authority: PublicKey) {
    return this.find([enc(SEEDS.provider), authority.toBytes()]);
  }
  stakeVault(authority: PublicKey) {
    return this.find([enc(SEEDS.stake), authority.toBytes()]);
  }
  /** A mint providers may stake in besides the settlement mint (`allow_stake_mint`). */
  stakeMint(mint: PublicKey) {
    return this.find([enc(SEEDS.stakeMint), mint.toBytes()]);
  }
  receiptKey(key: PublicKey) {
    return this.find([enc(SEEDS.receiptKey), key.toBytes()]);
  }
  offer(authority: PublicKey, root: string | Uint8Array) {
    return this.find([enc(SEEDS.offer), authority.toBytes(), rootBytes(root)]);
  }
  anchor(kind: AnchorKind, epoch: number | bigint) {
    return this.find([enc(SEEDS.anchor), Uint8Array.of(ANCHOR_KIND_SEED[kind]), u64le(epoch)]);
  }
  stats(authority: PublicKey, root: string | Uint8Array) {
    return this.find([enc(SEEDS.stats), authority.toBytes(), rootBytes(root)]);
  }
}
