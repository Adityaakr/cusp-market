/** Credit top-ups: what a deposit transaction must show before the gateway credits it. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkDeposit, type ParsedTx } from "../src/deposits";

const W = "Wa11et1111111111111111111111111111111111111";
const V = "Vau1t11111111111111111111111111111111111111";
const CUSP = "2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum";
const CIRCLE = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const OTHER = "So11111111111111111111111111111111111111112";
const NOW = 1_800_000_000_000;
const bal = (accountIndex: number, owner: string, mint: string, amount: bigint) => ({ accountIndex, owner, mint, uiTokenAmount: { amount: amount.toString(), decimals: 6 } });

function tx(o: { feePayer?: string; mint?: string; amount?: bigint; from?: string; to?: string; err?: unknown; blockTime?: number } = {}): ParsedTx {
  const mint = o.mint ?? CIRCLE;
  const amount = o.amount ?? 5_000_000n;
  const from = o.from ?? W;
  const to = o.to ?? V;
  return {
    slot: 7,
    blockTime: o.blockTime ?? NOW / 1000 - 30,
    meta: { err: o.err ?? null, preTokenBalances: [bal(1, from, mint, 20_000_000n), bal(2, to, mint, 1n)], postTokenBalances: [bal(1, from, mint, 20_000_000n - amount), bal(2, to, mint, 1n + amount)] },
    transaction: { message: { accountKeys: [{ pubkey: o.feePayer ?? W, signer: true }] } },
  };
}
const check = (t: ParsedTx) => checkDeposit(t, { account: W, vault: V, mints: [CUSP, CIRCLE], nowMs: NOW });
const code = (t: ParsedTx) => {
  const r = check(t);
  return r.ok ? "ok" : r.code;
};

test("a wallet's own transfer of an accepted mint to the vault is credited 1:1, in either mint", () => {
  assert.deepEqual(check(tx()), { ok: true, mint: CIRCLE, amountMicro: 5_000_000n, slot: 7, blockTime: NOW / 1000 - 30 });
  const r = check(tx({ mint: CUSP, amount: 10_000n }));
  assert.ok(r.ok && r.mint === CUSP && r.amountMicro === 10_000n);
});

test("a deposit is refused when it is not the wallet's own, not to the vault, in another mint, failed, too small or old", () => {
  assert.equal(code(tx({ feePayer: "Bu3fAQeYWEwcfUNgnRh8XVw6YLBk5jd9yQE7kg47quq5" })), "deposit_wrong_sender", "a CUSP co-signed payment (x402) is not a top-up");
  assert.equal(code(tx({ from: "0ther11111111111111111111111111111111111111" })), "deposit_wrong_sender");
  assert.equal(code(tx({ to: "0ther11111111111111111111111111111111111111" })), "deposit_wrong_destination");
  assert.equal(code(tx({ mint: OTHER })), "deposit_wrong_mint");
  assert.equal(code(tx({ err: { InstructionError: [0, "Custom"] } })), "deposit_failed");
  assert.equal(code(tx({ amount: 9_999n })), "deposit_too_small");
  assert.equal(code(tx({ blockTime: NOW / 1000 - 2 * 86_400 })), "deposit_too_old");
});

test("only what both left the wallet and reached the vault is credited", () => {
  const t = tx();
  // The vault also received 1 USDC from someone else in the same transaction.
  t.meta!.preTokenBalances!.push(bal(3, "Someone1111111111111111111111111111111111111", CIRCLE, 1_000_000n));
  t.meta!.postTokenBalances![1] = bal(2, V, CIRCLE, 1n + 6_000_000n);
  t.meta!.postTokenBalances!.push(bal(3, "Someone1111111111111111111111111111111111111", CIRCLE, 0n));
  const r = check(t);
  assert.ok(r.ok && r.amountMicro === 5_000_000n);
});
