/**
 * Credit top-ups (POST /v1/credits/deposit): a signed-in wallet sends one SPL transfer of an accepted mint to the
 * deposit address (the payments vault), then posts the signature. The gateway reads the confirmed transaction and
 * credits the account 1:1 in USD, once per signature.
 *
 * What counts is the token balances the transaction moved, not how it was built: the vault's token accounts of one
 * accepted mint must grow and the wallet's own must shrink by at least as much, and the wallet must have paid the fee
 * (so a payment CUSP co-signed, such as an x402 transfer, can never be claimed again as a deposit).
 */

export const DEPOSIT_MIN_MICRO = 10_000n;
/** The app's upper bound for one top-up; a larger transfer is still credited in full. */
export const DEPOSIT_MAX_MICRO = 1_000_000_000n;
/** A transfer older than this is not a top-up. */
export const DEPOSIT_MAX_AGE_MS = 24 * 3_600_000;

interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string; decimals: number };
}

/** The parts of a `getTransaction` (jsonParsed) answer the check reads. */
export interface ParsedTx {
  slot: number;
  blockTime: number | null;
  meta: { err: unknown; preTokenBalances?: TokenBalance[]; postTokenBalances?: TokenBalance[] } | null;
  transaction: { message: { accountKeys: ({ pubkey: string; signer?: boolean } | string)[] } };
}

export type DepositCheck =
  | { ok: true; mint: string; amountMicro: bigint; slot: number; blockTime: number | null }
  | { ok: false; code: "deposit_failed" | "deposit_wrong_sender" | "deposit_wrong_destination" | "deposit_wrong_mint" | "deposit_too_small" | "deposit_too_old"; message: string };

const sum = (bs: TokenBalance[] | undefined, owner: string, mint: string) =>
  (bs ?? []).filter((b) => b.owner === owner && b.mint === mint).reduce((n, b) => n + BigInt(b.uiTokenAmount.amount), 0n);

export function checkDeposit(tx: ParsedTx, p: { account: string; vault: string; mints: string[]; nowMs: number; minMicro?: bigint; maxAgeMs?: number }): DepositCheck {
  const fail = (code: Extract<DepositCheck, { ok: false }>["code"], message: string): DepositCheck => ({ ok: false, code, message });
  if (!tx.meta) return fail("deposit_failed", "the transaction has no status");
  if (tx.meta.err) return fail("deposit_failed", "the transaction failed on chain");
  const k0 = tx.transaction.message.accountKeys[0];
  const feePayer = typeof k0 === "string" ? k0 : k0?.pubkey;
  if (feePayer !== p.account) return fail("deposit_wrong_sender", "a top-up must be signed and paid for by the signed-in wallet");
  if (tx.blockTime !== null && p.nowMs - tx.blockTime * 1000 > (p.maxAgeMs ?? DEPOSIT_MAX_AGE_MS)) return fail("deposit_too_old", "only transfers from the last 24 hours can be credited");
  const pre = tx.meta.preTokenBalances;
  const post = tx.meta.postTokenBalances;
  const moved = [...new Set([...(pre ?? []), ...(post ?? [])].filter((b) => b.owner === p.vault).map((b) => b.mint))]
    .map((mint) => ({ mint, received: sum(post, p.vault, mint) - sum(pre, p.vault, mint), sent: sum(pre, p.account, mint) - sum(post, p.account, mint) }))
    .filter((m) => m.received > 0n);
  if (moved.length === 0) return fail("deposit_wrong_destination", "the transaction sent nothing to the deposit address");
  const accepted = moved.filter((m) => p.mints.includes(m.mint));
  if (accepted.length === 0) return fail("deposit_wrong_mint", `the deposit is not in an accepted mint (${p.mints.join(", ")})`);
  if (accepted.length > 1) return fail("deposit_wrong_mint", "one mint per top-up");
  const m = accepted[0]!;
  if (m.sent <= 0n) return fail("deposit_wrong_sender", "the tokens did not come from the signed-in wallet");
  const amount = m.received < m.sent ? m.received : m.sent;
  if (amount < (p.minMicro ?? DEPOSIT_MIN_MICRO)) return fail("deposit_too_small", `the smallest top-up is ${Number(p.minMicro ?? DEPOSIT_MIN_MICRO) / 1e6} USDC`);
  return { ok: true, mint: m.mint, amountMicro: amount, slot: tx.slot, blockTime: tx.blockTime };
}

export const explorerTx = (signature: string, cluster: string) => `https://explorer.solana.com/tx/${signature}${cluster === "mainnet" ? "" : `?cluster=${cluster}`}`;
