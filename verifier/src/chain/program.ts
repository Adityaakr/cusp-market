/**
 * The CUSP program v2 instructions the verifier signs or prepares (docs/spec.md section 8), built by hand from the
 * program's account structs and Anchor's encoding: an 8-byte discriminator, sha256("global:<name>")[..8], then the
 * Borsh-encoded arguments. Covered: score and usage anchors, post_score, model registration, the claim lifecycle the
 * claim verifier drives, funding developer vaults, and the developer's withdrawal (for the end-to-end runs).
 *
 * Devnet and localnet only: `assertNotMainnet` refuses the mainnet genesis before anything is sent.
 */
import { createHash } from "node:crypto";

import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Connection, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

export const CUSP_PROGRAM_V2 = new PublicKey("84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE");
export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const BPF_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

export async function assertNotMainnet(c: Connection): Promise<string> {
  const g = await c.getGenesisHash();
  if (g === MAINNET_GENESIS) throw new Error("refusing: this RPC is Solana mainnet");
  return g;
}

export const AnchorKind = { Receipts: 0, Usage: 1, Score: 2 } as const;
export const Role = { Operator: 0, Attestor: 1, ClaimVerifier: 2, Pauser: 3 } as const;

export const discriminator = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

/** Little Borsh writer for the argument types used here. */
class W {
  private parts: Buffer[] = [];
  u8(n: number) { this.parts.push(Buffer.from([n])); return this; }
  u16(n: number) { const b = Buffer.alloc(2); b.writeUInt16LE(n); this.parts.push(b); return this; }
  u32(n: number) { const b = Buffer.alloc(4); b.writeUInt32LE(n); this.parts.push(b); return this; }
  u64(n: bigint | number) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); this.parts.push(b); return this; }
  i64(n: bigint | number) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); this.parts.push(b); return this; }
  bytes(b: Uint8Array, len?: number) { if (len !== undefined && b.length !== len) throw new Error(`expected ${len} bytes, got ${b.length}`); this.parts.push(Buffer.from(b)); return this; }
  key(k: PublicKey) { return this.bytes(k.toBytes(), 32); }
  str(s: string) { const b = Buffer.from(s, "utf8"); this.u32(b.length); this.parts.push(b); return this; }
  done(name: string) { return Buffer.concat([discriminator(name), ...this.parts]); }
}

const hex32 = (h: string) => { const b = Buffer.from(h, "hex"); if (b.length !== 32) throw new Error(`expected 32 bytes of hex: ${h}`); return b; };
const u64le = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const pda = (seeds: (Buffer | Uint8Array)[], program = CUSP_PROGRAM_V2) => PublicKey.findProgramAddressSync(seeds, program)[0];

export const pdas = {
  config: (p = CUSP_PROGRAM_V2) => pda([Buffer.from("config")], p),
  provider: (authority: PublicKey, p = CUSP_PROGRAM_V2) => pda([Buffer.from("provider"), authority.toBytes()], p),
  pool: (p = CUSP_PROGRAM_V2) => pda([Buffer.from("pool")], p),
  poolVault: (p = CUSP_PROGRAM_V2) => pda([Buffer.from("pool_usdc")], p),
  model: (root: string, p = CUSP_PROGRAM_V2) => pda([Buffer.from("model"), hex32(root)], p),
  devVault: (root: string, p = CUSP_PROGRAM_V2) => pda([Buffer.from("devvault"), hex32(root)], p),
  devVaultUsdc: (root: string, p = CUSP_PROGRAM_V2) => pda([Buffer.from("devvault_usdc"), hex32(root)], p),
  anchor: (kind: number, epoch: number | bigint, p = CUSP_PROGRAM_V2) => pda([Buffer.from("anchor"), Buffer.from([kind]), u64le(epoch)], p),
  stats: (provider: PublicKey, root: string, p = CUSP_PROGRAM_V2) => pda([Buffer.from("stats"), provider.toBytes(), hex32(root)], p),
  programData: (p = CUSP_PROGRAM_V2) => PublicKey.findProgramAddressSync([p.toBytes()], BPF_UPGRADEABLE)[0],
};

const meta = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });

export interface ConfigParams {
  feeBps: number;
  devShareBps: number;
  maxRoyaltyBps: number;
  minStake: bigint;
  unbondingSecs: number;
  claimWindowSecs: number;
  unclaimedSweepSecs: number;
}

export function initConfigIx(o: { authority: PublicKey; admin: PublicKey; operator: PublicKey; attestors: [PublicKey, PublicKey, PublicKey]; claimVerifier: PublicKey; pauser: PublicKey; usdcMint: PublicKey; params: ConfigParams; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  const w = new W().key(o.admin).key(o.operator);
  for (const a of o.attestors) w.key(a);
  w.key(o.claimVerifier).key(o.pauser);
  const q = o.params;
  w.u16(q.feeBps).u16(q.devShareBps).u16(q.maxRoyaltyBps).u64(q.minStake).i64(q.unbondingSecs).i64(q.claimWindowSecs).i64(q.unclaimedSweepSecs);
  return new TransactionInstruction({
    programId: p,
    keys: [meta(o.authority, true, true), meta(pdas.programData(p), false, false), meta(pdas.config(p), false, true), meta(o.usdcMint, false, false), meta(pdas.pool(p), false, true), meta(pdas.poolVault(p), false, true), meta(TOKEN_PROGRAM_ID, false, false), meta(SystemProgram.programId, false, false)],
    data: w.done("init_config"),
  });
}

export function setRoleIx(o: { admin: PublicKey; role: number; slot: number; key: PublicKey; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  return new TransactionInstruction({ programId: p, keys: [meta(o.admin, true, false), meta(pdas.config(p), false, true)], data: new W().u8(o.role).u8(o.slot).key(o.key).done("set_role") });
}

/** Provider statuses an attestor can set. The verifier uses Probation and Active only; it never suspends. */
export const ProviderStatus = { Probation: 1, Active: 2 } as const;

export function setProviderStatusIx(o: { attestor: PublicKey; provider: PublicKey; status: (typeof ProviderStatus)[keyof typeof ProviderStatus]; reasonHash: string; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  return new TransactionInstruction({ programId: p, keys: [meta(o.attestor, true, false), meta(pdas.config(p), false, false), meta(pdas.provider(o.provider, p), false, true)], data: new W().u8(o.status).bytes(hex32(o.reasonHash), 32).done("set_provider_status") });
}

export function anchorEpochIx(o: { poster: PublicKey; kind: number; epoch: number; root: string; leavesHash: string; uri: string; count: number; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  return new TransactionInstruction({
    programId: p,
    keys: [meta(o.poster, true, true), meta(pdas.config(p), false, false), meta(pdas.anchor(o.kind, o.epoch, p), false, true), meta(SystemProgram.programId, false, false)],
    data: new W().u8(o.kind).u64(o.epoch).bytes(hex32(o.root), 32).bytes(hex32(o.leavesHash), 32).str(o.uri).u32(o.count).done("anchor_epoch"),
  });
}

export interface ScoreLeafArgs {
  provider: string;
  manifestRoot: string;
  scoreBps: number;
  rBps: number;
  vBps: number;
  lBps: number;
  tBps: number;
  n: number;
}

export function postScoreIx(o: { payer: PublicKey; epoch: number; leaf: ScoreLeafArgs; proof: string[]; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  const provider = new PublicKey(o.leaf.provider);
  const w = new W().u64(o.epoch).key(provider).bytes(hex32(o.leaf.manifestRoot), 32).u16(o.leaf.scoreBps).u16(o.leaf.rBps).u16(o.leaf.vBps).u16(o.leaf.lBps).u16(o.leaf.tBps).u32(o.leaf.n).u32(o.proof.length);
  for (const h of o.proof) w.bytes(hex32(h), 32);
  return new TransactionInstruction({
    programId: p,
    keys: [meta(o.payer, true, true), meta(pdas.anchor(AnchorKind.Score, o.epoch, p), false, false), meta(pdas.stats(provider, o.leaf.manifestRoot, p), false, true), meta(SystemProgram.programId, false, false)],
    data: w.done("post_score"),
  });
}

export interface RegisterModelArgs {
  manifestRoot: string;
  slug: string;
  hfRepo: string;
  hfCommit: string;
  weightsRoot: string;
  licenceClass: number;
  quantization: string;
  baseManifest: string | null;
}

export function registerModelIx(o: { payer: PublicKey; usdcMint: PublicKey; args: RegisterModelArgs; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  const a = o.args;
  const commit = Buffer.from(a.hfCommit, "hex");
  const data = new W().bytes(hex32(a.manifestRoot), 32).str(a.slug).str(a.hfRepo).bytes(commit, 20).bytes(hex32(a.weightsRoot), 32).u8(a.licenceClass).str(a.quantization).bytes(a.baseManifest ? hex32(a.baseManifest) : Buffer.alloc(32), 32).done("register_model");
  return new TransactionInstruction({
    programId: p,
    keys: [meta(o.payer, true, true), meta(pdas.config(p), false, true), meta(pdas.model(a.manifestRoot, p), false, true), meta(pdas.devVault(a.manifestRoot, p), false, true), meta(pdas.devVaultUsdc(a.manifestRoot, p), false, true), meta(o.usdcMint, false, false), meta(TOKEN_PROGRAM_ID, false, false), meta(SystemProgram.programId, false, false)],
    data,
  });
}

const claimKeys = (signer: PublicKey, root: string, p: PublicKey) => [meta(signer, true, false), meta(pdas.config(p), false, false), meta(pdas.model(root, p), false, true)];

export function attestModelClaimIx(o: { claimVerifier: PublicKey; manifestRoot: string; payout: PublicKey; royaltyBps: number; evidenceHash: string; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  return new TransactionInstruction({ programId: p, keys: claimKeys(o.claimVerifier, o.manifestRoot, p), data: new W().key(o.payout).u16(o.royaltyBps).bytes(hex32(o.evidenceHash), 32).done("attest_model_claim") });
}

export function finalizeModelClaimIx(o: { signer: PublicKey; manifestRoot: string; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  return new TransactionInstruction({ programId: p, keys: claimKeys(o.signer, o.manifestRoot, p), data: new W().done("finalize_model_claim") });
}

export function fundDevVaultsIx(o: { operator: PublicKey; usdcMint: PublicKey; source: PublicKey; epoch: number; entries: { manifestRoot: string; amountMicro: bigint }[]; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  const total = o.entries.reduce((a, e) => a + e.amountMicro, 0n);
  const w = new W().u64(o.epoch).u64(total).u32(o.entries.length);
  for (const e of o.entries) w.bytes(hex32(e.manifestRoot), 32).u64(e.amountMicro);
  return new TransactionInstruction({
    programId: p,
    keys: [
      meta(o.operator, true, false),
      meta(pdas.config(p), false, false),
      meta(pdas.anchor(AnchorKind.Usage, o.epoch, p), false, true),
      meta(o.source, false, true),
      meta(o.usdcMint, false, false),
      meta(TOKEN_PROGRAM_ID, false, false),
      ...o.entries.flatMap((e) => [meta(pdas.devVault(e.manifestRoot, p), false, true), meta(pdas.devVaultUsdc(e.manifestRoot, p), false, true)]),
    ],
    data: w.done("fund_dev_vaults"),
  });
}

export function withdrawRoyaltyIx(o: { payout: PublicKey; usdcMint: PublicKey; manifestRoot: string; destination?: PublicKey; amountMicro: bigint; program?: PublicKey }) {
  const p = o.program ?? CUSP_PROGRAM_V2;
  const destination = o.destination ?? getAssociatedTokenAddressSync(o.usdcMint, o.payout);
  return new TransactionInstruction({
    programId: p,
    keys: [meta(o.payout, true, false), meta(pdas.config(p), false, false), meta(pdas.model(o.manifestRoot, p), false, false), meta(pdas.devVault(o.manifestRoot, p), false, true), meta(pdas.devVaultUsdc(o.manifestRoot, p), false, true), meta(destination, false, true), meta(pdas.pool(p), false, true), meta(o.usdcMint, false, false), meta(TOKEN_PROGRAM_ID, false, false)],
    data: new W().u64(o.amountMicro).done("withdraw_royalty"),
  });
}

/** Decoded `ModelEntry.claim` and `DevVault` totals, for the e2e checks. */
export async function readClaimState(c: Connection, root: string, p = CUSP_PROGRAM_V2): Promise<{ state: number; payout: string; royaltyBps: number; challengeUntil: number } | null> {
  const info = await c.getAccountInfo(pdas.model(root, p), "confirmed");
  if (!info) return null;
  return decodeClaim(Buffer.from(info.data));
}

/** ModelEntry: discriminator, then fields in declaration order; the claim follows the descriptive strings. */
export function decodeClaim(d: Buffer): { state: number; payout: string; royaltyBps: number; challengeUntil: number } {
  let o = 8 + 32; // discriminator, manifest_root
  const skipStr = () => { o += 4 + d.readUInt32LE(o); };
  skipStr(); // slug
  skipStr(); // hf_repo
  o += 20 + 32 + 1; // hf_commit, weights_root, licence_class
  skipStr(); // quantization
  o += 32; // base_manifest
  const state = d[o]!; o += 1;
  const payout = new PublicKey(d.subarray(o, o + 32)).toBase58(); o += 32;
  const royaltyBps = d.readUInt16LE(o); o += 2;
  o += 8; // claimed_at
  const challengeUntil = Number(d.readBigInt64LE(o));
  return { state, payout, royaltyBps, challengeUntil };
}
