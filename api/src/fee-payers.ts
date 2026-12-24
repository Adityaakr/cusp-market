/**
 * Fee-payer balances. The gateway pays Solana fees with three keys:
 * - the operator, for receipt anchors;
 * - the leg-2 treasury, for payout channels;
 * - the lifecycle key, for x402 and leg-1 settlement.
 *
 * Each scheduled run reads their SOL in one RPC call, keeps the reading in D1 for `/v1/status`, and logs an alert line
 * for any key under the threshold. On devnet a low key also asks the public RPC for an airdrop, at most once a day per
 * key. That is the rate-limited `requestAirdrop` method, never a captcha faucet.
 */
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { hexSeed, type Env } from "./env";
import { JsonRpc, type AccountInfo } from "./payments/solana";

/** 0.1 SOL: a few hundred fee-paying transactions, and a day or more of anchors and settlements on devnet. */
export const FEE_PAYER_LOW_LAMPORTS = 100_000_000;
const AIRDROP_LAMPORTS = 1_000_000_000;
const AIRDROP_EVERY_MS = 86_400_000;
const PUBLIC_DEVNET_RPC = "https://api.devnet.solana.com";

export type FeeEnv = Env & { SOLANA_RPC_URL?: string; TREASURY_KEY?: string; LIFECYCLE_KEY?: string; FEE_PAYER_LOW_LAMPORTS?: string; CLUSTER?: string };

export interface FeePayer {
  name: string;
  address: string;
}

export interface FeePayerReading extends FeePayer {
  lamports: number;
  low: boolean;
  /** Ask for a devnet airdrop now (low, on devnet, and none asked in the last day). */
  airdrop: boolean;
}

/** The keys that pay the gateway's fees, from its secrets; one entry per address. */
export function feePayers(env: FeeEnv): FeePayer[] {
  const out: FeePayer[] = [];
  for (const [name, hex] of [["operator", env.OPERATOR_KEY], ["treasury", env.TREASURY_KEY], ["lifecycle", env.LIFECYCLE_KEY]] as const) {
    if (!hex) continue;
    try {
      const address = publicKeyOf(hexSeed(hex));
      if (!out.some((p) => p.address === address)) out.push({ name, address });
    } catch {
      /* a malformed key fails where it is used */
    }
  }
  return out;
}

/** What to report and do for each key, given its balance and when it last asked for an airdrop. */
export function assessFeePayers(payers: FeePayer[], accounts: (Pick<AccountInfo, "lamports"> | null)[], o: { lowLamports: number; devnet: boolean; lastAirdrop: Map<string, number>; now: number }): FeePayerReading[] {
  return payers.map((p, i) => {
    const lamports = accounts[i]?.lamports ?? 0;
    const low = lamports < o.lowLamports;
    const last = o.lastAirdrop.get(p.address);
    return { ...p, lamports, low, airdrop: low && o.devnet && (last === undefined || o.now - last >= AIRDROP_EVERY_MS) };
  });
}

/** One scheduled check: read, record, alert, and on devnet ask for an airdrop for a low key. */
export async function checkFeePayers(env: FeeEnv, deps: { rpc?: Pick<JsonRpc, "getMultipleAccounts">; airdrop?: (address: string, lamports: number) => Promise<string>; now?: number } = {}): Promise<FeePayerReading[]> {
  const payers = feePayers(env);
  const rpc = deps.rpc ?? (env.SOLANA_RPC_URL ? new JsonRpc(env.SOLANA_RPC_URL) : null);
  if (!payers.length || !rpc) return [];
  const now = deps.now ?? Date.now();
  const prior = await env.DB.prepare("SELECT address, airdrop_at FROM fee_payers").all<{ address: string; airdrop_at: number | null }>();
  const lastAirdrop = new Map((prior.results ?? []).filter((r) => r.airdrop_at).map((r) => [r.address, r.airdrop_at!] as const));
  const lowLamports = Number(env.FEE_PAYER_LOW_LAMPORTS) > 0 ? Number(env.FEE_PAYER_LOW_LAMPORTS) : FEE_PAYER_LOW_LAMPORTS;
  const readings = assessFeePayers(payers, await rpc.getMultipleAccounts(payers.map((p) => p.address)), { lowLamports, devnet: (env.CLUSTER ?? "devnet") === "devnet", lastAirdrop, now });
  const airdrop = deps.airdrop ?? ((address: string, lamports: number) => new JsonRpc(PUBLIC_DEVNET_RPC).call<string>("requestAirdrop", [address, lamports]));
  for (const r of readings) {
    let asked: string | null = null;
    if (r.low) console.log(`fee payer low: ${r.name} ${r.address} has ${(r.lamports / 1e9).toFixed(4)} SOL (alert below ${(lowLamports / 1e9).toFixed(2)})`);
    if (r.airdrop) {
      asked = await airdrop(r.address, AIRDROP_LAMPORTS).then(
        (sig) => `requested ${sig}`,
        (e: unknown) => `refused: ${String((e as Error)?.message ?? e).slice(0, 120)}`,
      );
      console.log(`fee payer airdrop: ${r.name} ${asked}`);
    }
    await env.DB.prepare(
      "INSERT INTO fee_payers (name, address, lamports, low, checked_at, airdrop_at, airdrop) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET address = excluded.address, lamports = excluded.lamports, low = excluded.low, checked_at = excluded.checked_at, airdrop_at = COALESCE(excluded.airdrop_at, fee_payers.airdrop_at), airdrop = COALESCE(excluded.airdrop, fee_payers.airdrop)",
    )
      .bind(r.name, r.address, r.lamports, r.low ? 1 : 0, now, r.airdrop ? now : null, asked)
      .run();
  }
  return readings;
}

/** For `/v1/status`: "ok", or which keys are low, from the last reading (an hour old at most). */
export async function feePayerStatus(db: D1Database, now = Date.now()): Promise<string> {
  const rows = await db.prepare("SELECT name, lamports, low FROM fee_payers WHERE checked_at > ?").bind(now - 3_600_000).all<{ name: string; lamports: number; low: number }>().catch(() => null);
  if (!rows || !rows.results?.length) return "not checked yet";
  const low = rows.results.filter((r) => r.low);
  return low.length ? `low: ${low.map((r) => `${r.name} ${(r.lamports / 1e9).toFixed(3)} SOL`).join(", ")}` : "ok";
}
