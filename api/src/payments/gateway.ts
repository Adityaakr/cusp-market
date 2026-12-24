/**
 * The gateway's payment wiring (docs/spec.md section 7): the payment engine over the ledger Durable Objects, session
 * mode's on-chain channel admission, and the 402 front door (x402 and MPP) for callers with no CUSP account.
 *
 * The front door needs LIFECYCLE_KEY (leg-1 payee, fee payer and x402 sponsor), OPERATOR_KEY (MPP channels' voucher
 * signer), PAYMENTS_VAULT, SOLANA_RPC_URL and the mint (LEG2_MINT); without them it is off and a request with no key
 * gets 401 as before. Session mode needs the RPC, the lifecycle key's public key and the vault.
 */
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { hexSeed, type Env } from "../env";
import { doBackends } from "./do-backends";
import { CuspPaymentEngine } from "./engine";
import { FrontDoor } from "./front-door";
import { treasuryOwnerFor, type OpsEnv } from "./ops";
import { chainSessionAdmission } from "./session-mode";
import { JsonRpc, keySigner } from "./solana";
import { SOLANA_DEVNET_CAIP2 } from "./x402";

/** CUSP's devnet test USDC (docs/provider-journey.md): the payment mint unless LEG2_MINT says otherwise. */
export const DEFAULT_PAYMENT_MINT = "2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum";

/** Circle's official devnet USDC: accepted alongside CUSP's test USDC (both 6 decimals, 1:1 USD). */
export const CIRCLE_DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

type PayEnv = Env & OpsEnv & { PAYMENTS_OPS?: DurableObjectNamespace; PRICE_PER_TOKEN_MICRO?: string; SESSION_CREDIT_MICRO?: string; DOOR_MAX_DEPOSIT_MICRO?: string; PAYMENT_MINTS?: string };

const mintOf = (env: PayEnv) => env.LEG2_MINT ?? DEFAULT_PAYMENT_MINT;

/** Every mint buyers may pay in (PAYMENT_MINTS, comma-separated), the primary (LEG2_MINT) first. */
export function paymentMints(env: Env): string[] {
  const e = env as PayEnv;
  const listed = (e.PAYMENT_MINTS ?? "").split(",").map((m) => m.trim()).filter(Boolean);
  return [...new Set([mintOf(e), ...listed])];
}

/** The engine, with session channels admitted from chain on first use. */
export function paymentEngine(env: Env): CuspPaymentEngine {
  const e = env as PayEnv;
  const lifecycle = e.LIFECYCLE_KEY ? publicKeyOf(hexSeed(e.LIFECYCLE_KEY)) : null;
  const admit =
    e.SOLANA_RPC_URL && lifecycle && e.PAYMENTS_VAULT
      ? chainSessionAdmission(new JsonRpc(e.SOLANA_RPC_URL), { payee: lifecycle, vault: e.PAYMENTS_VAULT, mint: mintOf(e), mints: paymentMints(env), minGraceSecs: 3600 }, e.SESSION_CREDIT_MICRO ?? "250000")
      : undefined;
  return new CuspPaymentEngine({ backends: doBackends(env), ...(admit ? { admitSessionChannel: (channel: string) => admit(channel) } : {}) });
}

/** Whether the 402 front door (x402 and MPP sessions) has the keys, vault and RPC it needs. */
export function doorConfigured(env: Env): boolean {
  const e = env as PayEnv;
  return !!(e.LIFECYCLE_KEY && e.OPERATOR_KEY && e.PAYMENTS_VAULT && e.SOLANA_RPC_URL);
}

/** The 402 front door, or null when it is not configured. */
export function frontDoor(env: Env, url: URL, engine: CuspPaymentEngine = paymentEngine(env)): FrontDoor | null {
  const e = env as PayEnv;
  if (!e.LIFECYCLE_KEY || !e.OPERATOR_KEY || !e.PAYMENTS_VAULT || !e.SOLANA_RPC_URL) return null;
  const ops = e.PAYMENTS_OPS ? (e.PAYMENTS_OPS.get(e.PAYMENTS_OPS.idFromName("ops")) as unknown as { trackChannel(channel: string, session: string, splits: { recipient: string; bps: number }[]): Promise<void> }) : undefined;
  return new FrontDoor({
    engine,
    rpc: new JsonRpc(e.SOLANA_RPC_URL),
    lifecycle: keySigner(hexSeed(e.LIFECYCLE_KEY).seed),
    operator: publicKeyOf(hexSeed(e.OPERATOR_KEY)),
    vault: e.PAYMENTS_VAULT,
    mint: mintOf(e),
    extraMints: paymentMints(env).slice(1),
    mppNetwork: e.PAYMENTS_CLUSTER === "localnet" ? "localnet" : "devnet",
    x402Network: SOLANA_DEVNET_CAIP2,
    pricePerTokenMicro: BigInt(e.PRICE_PER_TOKEN_MICRO ?? "1"),
    suggestedDepositMicro: 1_000_000n,
    minimumDepositMicro: 100_000n,
    maxDepositMicro: BigInt(e.DOOR_MAX_DEPOSIT_MICRO ?? "5000000"),
    // A key of its own for MPP challenges, derived from the session secret.
    challengeSecret: new TextEncoder().encode(`cusp.mpp.v1\n${e.SESSION_SECRET}`),
    realm: url.host,
    treasuryOwner: treasuryOwnerFor(e),
    ...(ops ? { ops } : {}),
  });
}
