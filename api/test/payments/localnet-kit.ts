/** Shared by the localnet runs: per-run keys, airdrops, a CUSP test mint and the record of what happened. */
import { ed25519 } from "@noble/curves/ed25519";

import { associatedTokenAddress, concat, createAtaIdempotentIx, JsonRpc, keySigner, pubkeyBytes, sendAndConfirm, SYSTEM_PROGRAM, TOKEN_PROGRAM, u32le, u64le, u8, type Instruction, type TxSigner } from "../../src/payments/solana";

export const USDC = 1_000_000n;
export type Key = TxSigner & { seed: Uint8Array };

export const newKey = (): Key => {
  const seed = ed25519.utils.randomPrivateKey();
  return { ...keySigner(seed), seed };
};

export class Run {
  readonly rpc: JsonRpc;
  readonly log: string[] = [];
  readonly txs: { what: string; signature: string }[] = [];
  readonly checks: { name: string; ok: boolean; detail: string }[] = [];
  constructor(url: string) {
    this.rpc = new JsonRpc(url);
  }
  say(s: string) {
    console.log(s);
    this.log.push(s);
  }
  record(what: string, signature: string): string {
    this.txs.push({ what, signature });
    return signature;
  }
  check(name: string, ok: boolean, detail: string) {
    this.checks.push({ name, ok, detail });
    this.say(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
  }
  get ok() {
    return this.checks.every((c) => c.ok);
  }
  async airdrop(to: string, sol: number) {
    await this.rpc.confirm(await this.rpc.requestAirdrop(to, sol * 1e9));
  }
  /** A test mint (6 decimals, no freeze authority), token accounts for `owners`, and `amount` minted to each of `funded`. */
  async testMint(authority: Key, owners: string[], funded: string[], amount: bigint): Promise<string> {
    const mintKey = newKey();
    const mint = mintKey.publicKey;
    const rent = await this.rpc.getMinimumBalanceForRentExemption(82);
    this.record("create test mint", await sendAndConfirm(this.rpc, authority, [createAccountIx(authority.publicKey, mint, rent, 82, TOKEN_PROGRAM), initMint2Ix(mint, authority.publicKey, 6)], [mintKey]));
    for (let i = 0; i < owners.length; i += 6) {
      this.record("create token accounts", await sendAndConfirm(this.rpc, authority, owners.slice(i, i + 6).map((o) => createAtaIdempotentIx(authority.publicKey, o, mint))));
    }
    for (let i = 0; i < funded.length; i += 6) {
      this.record("mint test USDC", await sendAndConfirm(this.rpc, authority, funded.slice(i, i + 6).map((o) => mintToIx(mint, associatedTokenAddress(mint, o), authority.publicKey, amount))));
    }
    return mint;
  }
  async balance(mint: string, owner: string): Promise<bigint> {
    return (await this.rpc.getTokenBalance(associatedTokenAddress(mint, owner))) ?? -1n;
  }
}

export function createAccountIx(from: string, account: string, lamports: number, space: number, owner: string): Instruction {
  return {
    programId: SYSTEM_PROGRAM,
    keys: [
      { pubkey: from, isSigner: true, isWritable: true },
      { pubkey: account, isSigner: true, isWritable: true },
    ],
    data: concat(u32le(0), u64le(BigInt(lamports)), u64le(BigInt(space)), pubkeyBytes(owner)),
  };
}

export const initMint2Ix = (mint: string, authority: string, decimals: number): Instruction => ({
  programId: TOKEN_PROGRAM,
  keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
  data: concat(u8(20), u8(decimals), pubkeyBytes(authority), u8(0)), // no freeze authority
});

export const mintToIx = (mint: string, dest: string, authority: string, amount: bigint): Instruction => ({
  programId: TOKEN_PROGRAM,
  keys: [
    { pubkey: mint, isSigner: false, isWritable: true },
    { pubkey: dest, isSigner: false, isWritable: true },
    { pubkey: authority, isSigner: true, isWritable: false },
  ],
  data: concat(u8(7), u64le(amount)),
});
