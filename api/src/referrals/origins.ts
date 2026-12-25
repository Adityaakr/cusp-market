/**
 * Whether a buyer is independent of the two sides of a referral. Rewards are paid only on what independent buyers spend
 * of their own money, so nobody earns by buying from themselves. A buyer's spend is left out when:
 *
 *   own_wallet     the paying wallet, the owner of the API key, or the payer of the payment channel is the referrer or
 *                  the invited provider
 *   same_network   it signed up from a network either of them has used (hashed addresses, as for the referral itself)
 *   shared_funds   it shares a funder with either: the wallet that sent it its first SOL, or one that recently sent it
 *                  a payment mint; or one of them funded the other
 *   free_credits   it is above what the buyer paid in: starter and faucet credits earn nobody a reward
 *   verifier       it is one of the verifier's own test accounts
 *
 * Known limits, on purpose: a funder with a thousand or more transactions (an exchange, a public faucet) and CUSP's own
 * paying wallets link nobody, and a wallet with a longer history than is read has no known first funder. Someone who
 * hides behind either still pays CUSP 2% and the model's developer 1% to get at most 1.5% back.
 */
import { decodeChannel, PAYMENT_CHANNELS_PROGRAM } from "../payments/channels";
import { associatedTokenAddress, isAddress, type JsonRpc } from "../payments/solana";

const DAY = 86_400_000;
/** Who funded a wallet is read again after this long, while it keeps buying. */
const RECHECK_MS = DAY;
const SIG_PAGE = 1000;
const MAX_PAGES = 2;
/** Recent payment-mint transfers looked at per mint, out of this many signatures. */
const RECENT = 4;
const RECENT_PAGE = 25;

export interface Buyer {
  /** Every wallet behind the account: the payer and, for an agent's key, its owner. */
  wallets: string[];
  /** Paid per request or from its own channel: nothing it spends can be free credits. */
  ownMoney: boolean;
}

export interface Origins {
  /** Who is behind a request's account, or null while that is not known. */
  buyer(account: string, keyOwner: string | null): Promise<Buyer | null>;
  /** Wallets that funded this one, or null while that is not known. */
  funders(wallet: string): Promise<string[] | null>;
  /** What this account paid in itself, micro-USDC. */
  paidIn(account: string): Promise<bigint>;
}

type Rpc = Pick<JsonRpc, "call" | "getAccountInfo">;
interface SigInfo {
  signature: string;
  err: unknown;
}
interface Balance {
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string };
}
interface Tx {
  meta: { err: unknown; preBalances: number[]; postBalances: number[]; preTokenBalances?: Balance[]; postTokenBalances?: Balance[] } | null;
  transaction: { message: { accountKeys: { pubkey: string }[] } };
}

/** The account that lost the most SOL in a transaction in which `wallet` gained some. */
export function solSender(tx: Tx, wallet: string): string | null {
  const m = tx.meta;
  if (!m || m.err) return null;
  const keys = tx.transaction.message.accountKeys.map((k) => k.pubkey);
  const moved = keys.map((k, i) => ({ k, d: (m.postBalances[i] ?? 0) - (m.preBalances[i] ?? 0) }));
  if (!moved.some((x) => x.k === wallet && x.d > 0)) return null;
  const from = moved.filter((x) => x.k !== wallet && x.d < 0).sort((a, b) => a.d - b.d)[0];
  return from?.k ?? null;
}

/** The owners that lost `mint` in a transaction in which `wallet` gained some. */
export function tokenSenders(tx: Tx, wallet: string, mint: string): string[] {
  const m = tx.meta;
  if (!m || m.err) return [];
  const by = new Map<string, bigint>();
  for (const b of m.postTokenBalances ?? []) if (b.mint === mint && b.owner) by.set(b.owner, (by.get(b.owner) ?? 0n) + BigInt(b.uiTokenAmount.amount));
  for (const b of m.preTokenBalances ?? []) if (b.mint === mint && b.owner) by.set(b.owner, (by.get(b.owner) ?? 0n) - BigInt(b.uiTokenAmount.amount));
  if ((by.get(wallet) ?? 0n) <= 0n) return [];
  return [...by].filter(([o, d]) => o !== wallet && d < 0n).map(([o]) => o);
}

/** `ours`: CUSP's wallets. `payouts`: signatures of referral payouts, which come from CUSP whoever sent them. */
export async function readFunders(rpc: Rpc, wallet: string, mints: string[], ours: Set<string>, payouts: Set<string> = new Set()): Promise<string[]> {
  const sigs = (address: string, limit: number, before?: string) => rpc.call<SigInfo[]>("getSignaturesForAddress", [address, { limit, ...(before ? { before } : {}) }]);
  const tx = (signature: string) => rpc.call<Tx | null>("getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
  const found = new Set<string>();
  let before: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const got = await sigs(wallet, SIG_PAGE, before);
    const last = got[got.length - 1];
    if (got.length < SIG_PAGE) {
      const first = last?.signature ?? before;
      const t = first ? await tx(first) : null;
      const from = t ? solSender(t, wallet) : null;
      if (from) found.add(from);
      break;
    }
    before = last!.signature;
  }
  for (const mint of mints) for (const s of (await sigs(associatedTokenAddress(mint, wallet), RECENT_PAGE)).filter((s) => !s.err && !payouts.has(s.signature)).slice(0, RECENT)) for (const o of tokenSenders((await tx(s.signature)) ?? { meta: null, transaction: { message: { accountKeys: [] } } }, wallet, mint)) found.add(o);
  const out: string[] = [];
  // A funder everyone shares says nothing about ownership.
  for (const f of found) if (!ours.has(f) && (await sigs(f, SIG_PAGE)).length < SIG_PAGE) out.push(f);
  return out.sort();
}

/**
 * Origins from the gateway's records and the chain, remembered in `wallet_origins`. At most `lookups` wallets are read
 * from chain per run; the rest are unknown until a later one, and their requests wait.
 */
export function chainOrigins(o: { db: D1Database; rpc: Rpc | null; mints: string[]; ours: string[]; channelSpent?: (account: string) => Promise<bigint>; channelPayer?: (channel: string) => Promise<string | null>; now?: number; lookups?: number }): Origins {
  const now = o.now ?? Date.now();
  const ours = new Set(o.ours);
  let left = o.lookups ?? 1;
  const memo = new Map<string, Promise<string[] | null>>();
  const cached = async (key: string, maxAge: number, read: (rpc: Rpc) => Promise<string[] | null>): Promise<string[] | null> => {
    const row = await o.db.prepare("SELECT funders, checked_at FROM wallet_origins WHERE wallet = ?").bind(key).first<{ funders: string; checked_at: number }>();
    if (row && now - row.checked_at < maxAge) return JSON.parse(row.funders) as string[];
    if (!o.rpc || left <= 0) return null;
    left--;
    try {
      const got = await read(o.rpc);
      if (!got) return null;
      // Funders are only ever added: one seen once stays a link.
      const all = [...new Set([...(row ? (JSON.parse(row.funders) as string[]) : []), ...got])].sort();
      await o.db.prepare("INSERT OR REPLACE INTO wallet_origins (wallet, funders, checked_at) VALUES (?, ?, ?)").bind(key, JSON.stringify(all), now).run();
      return all;
    } catch (e) {
      console.log(`wallet origins ${key}: ${String(e)}`);
      return null;
    }
  };
  const once = (key: string, f: () => Promise<string[] | null>) => {
    if (!memo.has(key)) memo.set(key, f());
    return memo.get(key)!;
  };
  return {
    async buyer(account, keyOwner) {
      if (account.startsWith("x402:")) return { wallets: [account.slice(5)], ownMoney: true };
      if (!isAddress(account)) return { wallets: [], ownMoney: false };
      if (await o.db.prepare("SELECT 1 FROM accounts WHERE id = ?").bind(account).first()) return { wallets: [account], ownMoney: false };
      // A payment channel: its payer never changes. The gateway keeps it from when the channel was attached; otherwise the chain says.
      const kept = await o.channelPayer?.(account).catch(() => null);
      const payer = kept ? [kept] : await once(account, () =>
        cached(account, Infinity, async (rpc) => {
          const a = await rpc.getAccountInfo(account);
          return a && a.owner === PAYMENT_CHANNELS_PROGRAM ? [decodeChannel(a.data).payer] : null;
        }),
      );
      return payer?.[0] ? { wallets: [...new Set([payer[0], ...(keyOwner ? [keyOwner] : [])])], ownMoney: true } : null;
    },
    funders: (wallet) => once(wallet, () => cached(wallet, RECHECK_MS, async (rpc) => {
        const { results } = await o.db.prepare("SELECT signature FROM referral_payouts WHERE payee = ? AND signature IS NOT NULL").bind(wallet).all<{ signature: string }>();
        return readFunders(rpc, wallet, o.mints, ours, new Set(results.map((r) => r.signature)));
      })),
    async paidIn(account) {
      const r = await o.db.prepare("SELECT COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS n FROM deposits WHERE account = ? AND credited_at IS NOT NULL").bind(account).first<{ n: number }>();
      return BigInt(r?.n ?? 0) + ((await o.channelSpent?.(account).catch(() => 0n)) ?? 0n);
    },
  };
}
