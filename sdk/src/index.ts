/**
 * @cusp/sdk: the TypeScript client for CUSP, the open marketplace for AI inference. See sdk/README.md.
 *
 * The root re-exports the web-safe API client and receipt checks, plus the web3.js helpers. Subpaths keep their own
 * namespaces: `@cusp/sdk/session`, `@cusp/sdk/node-protocol`, `@cusp/sdk/payment-channels`, `@cusp/sdk/program`,
 * `@cusp/sdk/agent-registry`, `@cusp/sdk/node`.
 */
export * from "./api";
export * from "./assemble";
export * from "./response";
export {
  COUNTERSIGN_V1_DOMAIN,
  countersign,
  countersignMessage,
  ENGINES,
  publicKeyOf,
  randomNonceHex,
  receiptV1Hash,
  receiptV1Message,
  RECEIPT_V1_DOMAIN,
  requestHashV1,
  responseHashV1,
  seedFromSecretKey,
  signDetached,
  signReceiptV1,
  verifyCountersignature,
  verifyDetached,
  verifyReceiptV1,
  type AssembledResponse,
  type CheckResult,
  type Countersignature,
  type CountersignatureFields,
  type Ed25519Seed,
  type Engine,
  type HashedRequest,
  type ReceiptV1,
  type ReceiptV1Expectations,
  type Sampling,
  type SignedReceiptV1,
} from "./receipt-v1";
export * from "./constants";
export * from "./crypto";
export * from "./manifest";
export * from "./receipt";
export * from "./request-auth";
export * from "./units";
// The web3.js classes the helpers take and return, so callers share one copy of the library.
export { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
