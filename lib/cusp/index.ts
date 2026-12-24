/**
 * The app's data layer. `CuspApi` (api.ts) talks to the CUSP gateway (docs/spec.md section 10), or serves labelled
 * sample data (fixtures/) when no gateway is set or a route is not served yet.
 */
export { ApiError, CuspApi, SampleOnlyError, priceSplit, type ChatRequest, type ChatResult, type Source, type Sourced } from "./api";
export * from "./api-types";
export { BUILD_API_URL, explorerUrl, NODE_INSTALL, REPO_URL } from "./config";

/** Solana RPC for the wallet adapter (signing only; the app reads chain state through the gateway). */
export const SOLANA_RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
