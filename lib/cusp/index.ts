/**
 * The one switch between data sources. NEXT_PUBLIC_CUSP_MODE=local (default)
 * runs the in-memory market in the browser; =chain runs against the CUSP
 * program on a local validator and the CUSP gateway (start both with
 * `npm run dev:chain`). Endpoints: NEXT_PUBLIC_SOLANA_RPC_URL,
 * NEXT_PUBLIC_CUSP_GATEWAY_URL, NEXT_PUBLIC_CUSP_FAUCET_URL.
 */
import type { CuspClient, CuspMode } from "./types";

export const CUSP_MODE: CuspMode = process.env.NEXT_PUBLIC_CUSP_MODE === "chain" ? "chain" : "local";
export const SOLANA_RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "http://127.0.0.1:18899";
export const CHAIN_GATEWAY_URL = process.env.NEXT_PUBLIC_CUSP_GATEWAY_URL ?? "http://127.0.0.1:18080";

/** Chain mode loads the SDK (Anchor, web3.js) only when it is used. */
export async function createCuspClient(): Promise<CuspClient> {
  if (CUSP_MODE === "chain") {
    const { ChainCuspClient } = await import("./chain");
    return new ChainCuspClient(SOLANA_RPC_URL);
  }
  const { LocalCuspClient } = await import("./local");
  return new LocalCuspClient();
}

export { LocalCuspClient, CuspError, FAUCET_AMOUNT } from "./local";
export * from "./types";
