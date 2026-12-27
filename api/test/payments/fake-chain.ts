/** A chain that runs the payment-channels program's money moves, enough to see where each payment's USDC ends up. */
import { decodeBase58, encodeBase58 } from "@cusp/sdk/base58";
import { ed25519 } from "@noble/curves/ed25519";

import { CHANNEL_ACCOUNT_LEN, decodeChannel, PAYMENT_CHANNELS_PROGRAM, PC_IX, splitsHash } from "../../src/payments/channels";
import { decodeTransaction, type SolanaRpc } from "../../src/payments/solana";
import { decodeOpenTx } from "../../src/payments/wire";

const OPEN = 0;
const SEALED = 1;
const CLOSING = 2;
const DISTRIBUTED = 3;

export class FakeChain {
  slot = 5000;
  accounts = new Map<string, Uint8Array>();
  /** Net USDC by owner, in micro-USDC: negative is paid out. Escrowed money belongs to nobody. */
  balances = new Map<string, bigint>();
  sent: string[] = [];
  /** Throws for the next transactions whose main instruction is one of these. */
  failing = new Set<string>();
  /** Lands the transaction, then fails as if nobody answered. */
  lostAnswer = false;
  lookups = 0;

  constructor(
    readonly blockhash: string,
    readonly vault: string,
  ) {}

  private pay(owner: string, amount: bigint) {
    this.balances.set(owner, (this.balances.get(owner) ?? 0n) + amount);
  }

  channel(address: string) {
    const d = this.accounts.get(address);
    return d ? decodeChannel(d) : null;
  }

  requestClose(address: string, at: number) {
    const d = this.accounts.get(address)!;
    d[3] = CLOSING;
    new DataView(d.buffer).setBigInt64(36, BigInt(at), true);
  }

  private apply(wire: Uint8Array): string {
    const tx = decodeTransaction(wire);
    for (let i = 0; i < tx.numRequiredSignatures; i++) {
      if (!ed25519.verify(tx.signatures[i]!, tx.message, decodeBase58(tx.keys[i]!))) throw new Error(`signature ${i} is missing or invalid`);
    }
    const names: string[] = [];
    let voucher = 0n;
    for (const ix of tx.instructions) {
      const program = tx.keys[ix.programIndex]!;
      if (program === "Ed25519SigVerify111111111111111111111111111") {
        const at = new DataView(ix.data.buffer, ix.data.byteOffset).getUint16(2 + 8, true);
        voucher = new DataView(ix.data.buffer, ix.data.byteOffset + at).getBigUint64(34, true);
      }
      if (program !== PAYMENT_CHANNELS_PROGRAM) continue;
      const k = (n: number) => tx.keys[ix.accounts[n]!]!;
      const name = Object.entries(PC_IX).find(([, v]) => v === ix.data[0])![0];
      if (this.failing.has(name)) throw new Error(`fetch failed: ${name} https://rpc.example/?api-key=SECRET`);
      names.push(name);
      const view = (a: string) => new DataView(this.accounts.get(a)!.buffer);
      if (name === "open") {
        const o = decodeOpenTx(Buffer.from(wire).toString("base64"), { feePayer: tx.keys[0]! });
        if (this.accounts.has(o.channel)) throw new Error("the channel exists");
        const d = new Uint8Array(CHANNEL_ACCOUNT_LEN);
        const v = new DataView(d.buffer);
        d[0] = 1;
        d[3] = OPEN;
        v.setBigUint64(4, o.salt, true);
        v.setBigUint64(12, o.deposit, true);
        v.setUint32(52, o.gracePeriod, true);
        d.set(splitsHash(o.splits), 56);
        const at: [string, number][] = [[o.payer, 88], [o.payee, 120], [o.authorizedSigner, 152], [o.mint, 184], [o.rentPayer, 216]];
        for (const [key, off] of at) d.set(decodeBase58(key), off);
        v.setBigUint64(248, o.openSlot, true);
        this.accounts.set(o.channel, d);
        this.pay(o.payer, -o.deposit);
      } else if (name === "topUp") {
        const amount = new DataView(ix.data.buffer, ix.data.byteOffset).getBigUint64(1, true);
        const v = view(k(1));
        v.setBigUint64(12, v.getBigUint64(12, true) + amount, true);
        this.pay(k(0), -amount);
      } else if (name === "settleAndSeal") {
        const c = decodeChannel(this.accounts.get(k(1))!);
        if (ix.data[1]) {
          if (voucher <= c.settled || voucher > c.deposit) throw new Error("bad voucher amount");
          view(k(1)).setBigUint64(20, voucher, true);
        }
        this.accounts.get(k(1))![3] = SEALED;
      } else if (name === "distribute") {
        const c = decodeChannel(this.accounts.get(k(0))!);
        this.pay(this.vault, c.settled - c.payoutWatermark);
        view(k(0)).setBigUint64(28, c.settled, true);
        if (c.status === "sealed") {
          this.pay(c.payer, c.deposit - c.settled);
          this.accounts.get(k(0))![3] = DISTRIBUTED;
        }
      } else if (name === "reclaim") {
        const c = decodeChannel(this.accounts.get(k(0))!);
        if (c.status !== "distributed" || BigInt(this.slot) <= c.openSlot + 1500n || k(1) !== c.rentPayer) throw new Error("not reclaimable");
        this.accounts.delete(k(0));
      }
    }
    this.sent.push(names.join("+") || "other");
    return encodeBase58(tx.signatures[0]!);
  }

  readonly rpc: SolanaRpc = {
    getSlot: async () => this.slot,
    getLatestBlockhash: async () => ({ blockhash: this.blockhash, lastValidBlockHeight: 1 }),
    getAccountInfo: async (a: string) => (this.lookups++, this.accounts.has(a) ? { owner: PAYMENT_CHANNELS_PROGRAM, data: this.accounts.get(a)!.slice(), lamports: 1, executable: false } : null),
    getMultipleAccounts: async (as: string[]) => Promise.all(as.map((a) => this.rpc.getAccountInfo(a))),
    sendTransaction: async (wire: Uint8Array) => {
      const sig = this.apply(wire);
      if (this.lostAnswer) throw new Error("timed out");
      return sig;
    },
    confirm: async () => undefined,
  } as SolanaRpc;
}
