import type { AccountLedger, ProviderLedger } from "./payments/ledger";
import type { ProviderConnection } from "./node/connection";

export interface Env {
  DB: D1Database;
  PROVIDERS: DurableObjectNamespace<ProviderConnection>;
  LEDGER: DurableObjectNamespace<AccountLedger>;
  /** Leg-2: one ProviderLedger per provider authority (`idFromName(provider)`), lane M. */
  PROVIDER_LEDGER: DurableObjectNamespace<ProviderLedger>;
  /** Hex ed25519 seeds (secrets): OPERATOR_KEY signs operator-mode vouchers, ROUTER_KEY signs leg-2 vouchers. */
  OPERATOR_KEY?: string;
  ROUTER_KEY?: string;
  OPERATOR_DEPOSIT_CAP_MICRO?: string;
  LEG2_MAX_DEPOSIT_MICRO?: string;
  RATE_LIMITER?: RateLimit;
  /** Per account across all its keys, so more keys do not mean more requests. */
  ACCOUNT_LIMITER?: RateLimit;
  /** Per network for GET requests: each one costs a database read. */
  READ_LIMITER?: RateLimit;
  /** Workers AI, for the CUSP-operated reference adapter (src/house/workers-ai.ts). */
  AI?: Ai;
  /** Hex 32-byte ed25519 seed the Workers AI house node signs receipts with. Secret. */
  HOUSE_AI_KEY?: string;
  /** Tokens a day the Workers AI house node may serve (default 300000, inside the free allowance). */
  HOUSE_AI_DAILY_TOKENS?: string;
  /** Leg-2 settlement mint (default: CUSP's devnet test USDC). */
  LEG2_MINT?: string;
  /** Owner of the payment-channels treasury account that receives distribute remainders (default: the operator key). */
  TREASURY_OWNER?: string;
  /** Per-IP limit across the API, and per-IP sign-ups (Workers rate-limit bindings). */
  IP_LIMITER?: RateLimit;
  /** New accounts per network (hashed IP) per day that receive starter credits (default 3). */
  STARTER_PER_IP_PER_DAY?: string;
  /** "1" lists `cusp/auto` in GET /v1/models. Requests may name it either way. */
  LIST_AUTO_MODEL?: string;
  /** Least time a node gets to its first token while another could take over, ms (default 60000). */
  FIRST_TOKEN_TIMEOUT_MS?: string;
  /** Spend cap per account per day, micro-USDC (default 1000000). */
  DAILY_SPEND_CAP_MICRO?: string;
  /** Hex 32-byte ed25519 seed: countersignatures (and leg-2 vouchers until lane M splits the router key). Secret. */
  GATEWAY_KEY: string;
  /** HMAC secret for sign-in challenges and session tokens. Secret. */
  SESSION_SECRET: string;
  /** Privy app for email sign-in (auth/privy.ts): the public app ID, and the app secret. Email sign-in is off without both. */
  PRIVY_APP_ID?: string;
  /** Secret. */
  PRIVY_APP_SECRET?: string;
  /** Bearer token for admin endpoints (test credit top-ups). Secret. */
  ADMIN_TOKEN?: string;
  /** JSON array of HouseProvider: providers allowed and priced before the program's accounts are synced. */
  HOUSE_PROVIDERS?: string;
  FEE_BPS?: string;
  DEV_SHARE_BPS?: string;
  STARTER_CREDIT_MICRO?: string;
  /** Domain shown in the wallet sign-in message. */
  SIGNIN_DOMAIN?: string;
  /** Pages allowed to name themselves in a sign-in message (comma-separated origins; localhost is always allowed). */
  SIGNIN_ORIGINS?: string;
  /** Verifier public keys allowed on /v1/verifier/* (comma-separated base58). */
  VERIFIER_KEYS?: string;
  /** Accounts the verifier buys its canaries from (comma-separated): not organic traffic. */
  VERIFIER_ACCOUNTS?: string;
  /** Correct requests from real buyers an invited provider serves before its referral counts (default 100). */
  REFERRAL_MIN_REQUESTS?: string;
  /** This gateway's public URL (anchor leaf-file URIs; the cron has no request to read it from). */
  PUBLIC_API_URL?: string;
  CLUSTER?: string;
}

export interface HouseOffer {
  priceIn: string;
  priceOut: string;
  priceCached: string;
  version: number;
}

export interface HouseProvider {
  provider: string;
  name: string;
  operator: "cusp" | "independent";
  status: "probation" | "active";
  signers: string[];
  offers: Record<string, HouseOffer>;
  /** Set for a house node that runs inside the gateway instead of dialling in. */
  builtin?: "workers-ai";
}

export function houseProviders(env: Pick<Env, "HOUSE_PROVIDERS">): HouseProvider[] {
  if (!env.HOUSE_PROVIDERS) return [];
  try {
    const v = JSON.parse(env.HOUSE_PROVIDERS) as HouseProvider[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function fees(env: Pick<Env, "FEE_BPS" | "DEV_SHARE_BPS">): { feeBps: number; devShareBps: number; royaltyBps: number } {
  return { feeBps: Number(env.FEE_BPS ?? 200), devShareBps: Number(env.DEV_SHARE_BPS ?? 100), royaltyBps: 0 };
}

export function hexSeed(hex: string): { seed: Uint8Array } {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("a signing key must be 64 hex characters (a 32-byte ed25519 seed)");
  return { seed: Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16))) };
}
