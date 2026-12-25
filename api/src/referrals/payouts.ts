/**
 * Sending referral payouts: one USDC transfer per `referral_payouts` row, from CUSP's operator account (where its fee
 * is) to the wallet's own token account, on devnet only. The gateway's cron does it when it holds the operator key;
 * scripts/referral-payout.ts does the same from a machine that does, through the admin routes.
 *
 * Never twice: the signature is stored, by whoever changes it first, before the transaction is sent. A payout with a
 * signature is only looked up; it is rebuilt only once that transaction failed, or can no longer land.
 */
import { mainnetProblem } from "@cusp/sdk/agent-onchain";

import { associatedTokenAddress, buildTransaction, concat, createAtaIdempotentIx, TOKEN_PROGRAM, u64le, u8, type Instruction, type JsonRpc, type TxSigner } from "../payments/solana";

const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const PER_RUN = 5;

export interface Payout {
  id: string;
  payee: string;
  day: number;
  amountMicro: string;
  signature: string | null;
  lastValidHeight: number | null;
}

export interface PayoutStore {
  open(): Promise<Payout[]>;
  /** Record the transaction about to be sent, if the payout still has the one we read. False: someone else has it. */
  claim(p: Payout, signature: string, lastValidHeight: number): Promise<boolean>;
  settle(p: Payout, signature: string): Promise<void>;
}

export function dbStore(db: D1Database, now = () => Date.now()): PayoutStore {
  return {
    async open() {
      const { results } = await db.prepare(`SELECT id, payee, day, amount_micro, signature, last_valid_height FROM referral_payouts WHERE paid_at IS NULL ORDER BY day, payee LIMIT 100`).all<{ id: string; payee: string; day: number; amount_micro: number; signature: string | null; last_valid_height: number | null }>();
      return results.map((r) => ({ id: r.id, payee: r.payee, day: r.day, amountMicro: String(r.amount_micro), signature: r.signature, lastValidHeight: r.last_valid_height }));
    },
    async claim(p, signature, h) {
      return !!(await db.prepare("UPDATE referral_payouts SET signature = ?, last_valid_height = ? WHERE id = ? AND paid_at IS NULL AND signature IS ?").bind(signature, h, p.id, p.signature).run()).meta.changes;
    },
    async settle(p, signature) {
      await db.prepare("UPDATE referral_payouts SET paid_at = ? WHERE id = ? AND signature = ? AND paid_at IS NULL").bind(now(), p.id, signature).run();
    },
  };
}

export function payoutInstructions(from: string, p: Pick<Payout, "payee" | "amountMicro" | "day">, mint: string): Instruction[] {
  return [
    createAtaIdempotentIx(from, p.payee, mint),
    {
      programId: TOKEN_PROGRAM,
      data: concat(u8(12), u64le(BigInt(p.amountMicro)), u8(6)),
      keys: [
        { pubkey: associatedTokenAddress(mint, from), isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: associatedTokenAddress(mint, p.payee), isSigner: false, isWritable: true },
        { pubkey: from, isSigner: true, isWritable: false },
      ],
    },
    { programId: MEMO_PROGRAM, keys: [], data: new TextEncoder().encode(`cusp referral payout, work before ${new Date(p.day * 86_400_000).toISOString().slice(0, 10)}`) },
  ];
}

export type PayoutResult = { payee: string; day: number; amountMicro: string; state: "paid" | "waiting" | "failed"; signature: string | null; detail?: string };
type Rpc = Pick<JsonRpc, "url" | "call" | "getLatestBlockhash" | "getTokenBalance" | "sendTransaction" | "confirm">;

/** Refuses any cluster that is, or says it is, mainnet. */
export async function assertDevnet(rpc: Pick<JsonRpc, "url" | "call">): Promise<void> {
  const problem = mainnetProblem(rpc.url, await rpc.call<string>("getGenesisHash", []));
  if (problem) throw new Error(`referral payouts run on devnet only: ${problem}`);
}

export async function sendPayouts(store: PayoutStore, rpc: Rpc, payer: TxSigner, mint: string, limit = PER_RUN): Promise<PayoutResult[]> {
  const todo = (await store.open()).slice(0, limit);
  if (!todo.length) return [];
  await assertDevnet(rpc);
  const out: PayoutResult[] = [];
  for (const p of todo) {
    const r = { payee: p.payee, day: p.day, amountMicro: p.amountMicro };
    try {
      if (p.signature) {
        const s = (await rpc.call<{ value: ({ err: unknown; confirmationStatus: string | null } | null)[] }>("getSignatureStatuses", [[p.signature], { searchTransactionHistory: true }])).value[0];
        if (s && !s.err) {
          const done = s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized";
          if (done) await store.settle(p, p.signature);
          out.push({ ...r, state: done ? "paid" : "waiting", signature: p.signature });
          continue;
        }
        if (!s && (await rpc.call<number>("getBlockHeight", [{ commitment: "finalized" }])) <= (p.lastValidHeight ?? 0)) {
          out.push({ ...r, state: "waiting", signature: p.signature, detail: "sent, not seen yet" });
          continue;
        }
      }
      const have = await rpc.getTokenBalance(associatedTokenAddress(mint, payer.publicKey));
      if (have === null || have < BigInt(p.amountMicro)) throw new Error(`the paying account holds ${have ?? 0n} micro-USDC, ${p.amountMicro} needed`);
      const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash();
      const tx = await buildTransaction(payer, payoutInstructions(payer.publicKey, p, mint), blockhash);
      if (!(await store.claim(p, tx.signature, lastValidBlockHeight))) {
        out.push({ ...r, state: "waiting", signature: null, detail: "another run is paying it" });
        continue;
      }
      await rpc.sendTransaction(tx.wire);
      await rpc.confirm(tx.signature, 30_000);
      await store.settle({ ...p, signature: tx.signature }, tx.signature);
      out.push({ ...r, state: "paid", signature: tx.signature });
    } catch (e) {
      out.push({ ...r, state: "failed", signature: null, detail: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
