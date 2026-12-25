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
  receiptTimingProblem,
  signTimingStatement,
  timingStatementMessage,
  TIMING_V1_DOMAIN,
  verifyTimingStatement,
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
  type ReceiptTiming,
  type TimingStatement,
  type TimingStatementFields,
} from "./receipt-v1";
// `verify` is taken at the root by the legacy ed25519 helper (./crypto): there it is `verifyAnswer`;
// `@cusp/sdk/receipt-verify` exports it as `verify`.
export {
  evidenceOf,
  receiptLeafHex,
  responseOf,
  rootFromProof,
  TIMING_SLACK_MS,
  verify as verifyAnswer,
  type AnchorEvidence,
  type AnswerCheck,
  type AnswerEvidence,
  type AnswerVerdict,
  type CheckStatus,
  type VerifyOptions,
} from "./receipt-verify";
export * from "./constants";
export * from "./crypto";
export * from "./manifest";
export * from "./receipt";
export * from "./request-auth";
export * from "./units";
// The web3.js classes the helpers take and return, so callers share one copy of the library.
export { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
