/**
 * The one switch between data sources. NEXT_PUBLIC_CUSP_MODE=local (default)
 * runs the in-memory market; =chain uses the protocol client against the RPC
 * in NEXT_PUBLIC_SOLANA_RPC_URL (default: the local validator).
 */
import { CHAIN_RPC_URL, createChainClient } from "./chain";
import { LocalCuspClient } from "./local";
import type { CuspClient, CuspMode } from "./types";

export const CUSP_MODE: CuspMode = process.env.NEXT_PUBLIC_CUSP_MODE === "chain" ? "chain" : "local";
export const SOLANA_RPC_URL = CHAIN_RPC_URL;

export function createCuspClient(): CuspClient {
  return CUSP_MODE === "chain" ? createChainClient() : new LocalCuspClient();
}

export { LocalCuspClient, CuspError, FAUCET_AMOUNT } from "./local";
export * from "./types";
