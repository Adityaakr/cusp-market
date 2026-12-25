/** What the referral jobs need from the gateway's settings, and the cron's run: accrue, write down what is due, pay. */
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { hexSeed, type Env } from "../env";
import { paymentMints, primaryMint } from "../payments/mints";
import { JsonRpc, keySigner } from "../payments/solana";
import { chainOrigins, type Origins } from "./origins";
import { dbStore, sendPayouts, type PayoutResult } from "./payouts";
import { accrueReferrals, planPayouts } from "./rewards";

type JobEnv = Env & { SOLANA_RPC_URL?: string; PAYMENT_MINTS?: string; PAYMENTS_VAULT?: string; PROVIDER_FAUCET_KEY?: string; LIFECYCLE_KEY?: string; TREASURY_KEY?: string; SHARED_FUNDERS?: string };

/** CUSP's own wallets: being paid or funded by them links nobody. */
function ours(env: JobEnv): string[] {
  const keys = [env.OPERATOR_KEY, env.ROUTER_KEY, env.PROVIDER_FAUCET_KEY, env.LIFECYCLE_KEY, env.TREASURY_KEY].filter((k): k is string => !!k);
  return [...keys.map((k) => publicKeyOf(hexSeed(k))), ...(env.PAYMENTS_VAULT ? [env.PAYMENTS_VAULT] : []), ...(env.SHARED_FUNDERS ?? "").split(",").map((s) => s.trim()).filter(Boolean)];
}

export function originsFor(env: Env, now?: number, lookups?: number): Origins {
  const e = env as JobEnv;
  const channel = async (account: string) => (await env.LEDGER.get(env.LEDGER.idFromName(account)).view(account)).channel;
  return chainOrigins({
    db: env.DB,
    rpc: e.SOLANA_RPC_URL ? new JsonRpc(e.SOLANA_RPC_URL, { retries: 1 }) : null,
    mints: paymentMints(e),
    ours: ours(e),
    channelSpent: async (account) => BigInt((await channel(account))?.spentMicro ?? "0"),
    channelPayer: async (account) => (await channel(account))?.payer ?? null,
    now,
    lookups,
  });
}

/** Paying needs the operator key, an RPC and a gateway that is on devnet. */
export async function payReferrals(env: Env): Promise<PayoutResult[]> {
  const e = env as JobEnv;
  if (!e.OPERATOR_KEY || !e.SOLANA_RPC_URL || (e.CLUSTER ?? "devnet") !== "devnet") return [];
  return sendPayouts(dbStore(env.DB), new JsonRpc(e.SOLANA_RPC_URL, { retries: 2 }), keySigner(hexSeed(e.OPERATOR_KEY).seed), primaryMint(e));
}

export async function runReferralRewards(env: Env, o: { now?: number; lookups?: number; send?: boolean } = {}): Promise<{ taken_in: number; planned: { payee: string; day: number; amount_micro: string }[]; paid: PayoutResult[] }> {
  const taken = await accrueReferrals({ db: env.DB, env, origins: originsFor(env, o.now, o.lookups), now: o.now });
  const planned = await planPayouts(env.DB, o.now);
  return { taken_in: taken, planned: planned.map((p) => ({ payee: p.payee, day: p.day, amount_micro: p.amountMicro.toString() })), paid: o.send === false ? [] : await payReferrals(env) };
}
