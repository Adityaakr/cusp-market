/**
 * Receipt v1 (docs/spec.md section 4). The provider node signs one per request with a receipt key registered on
 * chain; the gateway countersigns what it billed. Depends only on @noble, so it runs in browsers, Node and Workers.
 */
import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes, randomBytes } from "@noble/hashes/utils";

import { decodeBase58, encodeBase58 } from "./base58";
import { canonicalJson } from "./canonical";

export const RECEIPT_V1_DOMAIN = "cusp.receipt.v1";
export const COUNTERSIGN_V1_DOMAIN = "cusp.countersign.v1";
export const TIMING_V1_DOMAIN = "cusp.timing.v1";

export const ENGINES = ["vllm", "sglang", "llama.cpp", "ollama", "mlx", "lmstudio", "workers-ai", "upstream"] as const;
export type Engine = (typeof ENGINES)[number];

export interface Sampling {
  temperature: number | null;
  top_p: number | null;
  top_k: number | null;
  max_tokens: number | null;
  seed: number | null;
}

export interface ReceiptV1 {
  v: 1;
  requestId: string;
  provider: string;
  signer: string;
  model: string;
  manifestRoot: string;
  quantization: string;
  kvCacheDtype: string | null;
  engine: Engine | string;
  engineVersion: string | null;
  gpuClass: string | null;
  servedVia: "self" | "upstream";
  upstream: string | null;
  sampling: Sampling;
  requestHash: string;
  responseHash: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  finishReason: string | null;
  ttftMs: number;
  latencyMs: number;
  /**
   * Parts of `ttftMs`, when the engine reports them: waiting for a slot, and reading the prompt. Leave a field out
   * when it is unknown; an absent field is not in the signed message, so receipts without them hash as before.
   */
  queueMs?: number;
  prefillMs?: number;
  /**
   * When the provider's node got the request and sent the first and last token, in unix milliseconds by the node's
   * clock. Signed with everything else, so it is tied to this request hash, this model build and this receipt key.
   * Left out by nodes that predate it; an absent field is not in the signed message, so their receipts hash as before.
   */
  timing?: ReceiptTiming;
  servedAt: number;
  offerVersion: number;
  nonce: string;
}

/** The provider's own clock readings for one request (receipt v1 `timing`). */
export interface ReceiptTiming {
  receivedAt: number;
  /** Null when no token was sent (an empty answer). */
  firstTokenAt: number | null;
  lastTokenAt: number | null;
}

export interface SignedReceiptV1 {
  receipt: ReceiptV1;
  /** Hex ed25519 signature over `receiptV1Message(receipt)` by `receipt.signer`. */
  signature: string;
}

export interface CountersignatureFields {
  requestId: string;
  receiptHash: string;
  /** Micro-USDC billed to the payer, as a decimal string. */
  billedMicro: string;
  payer: string;
  channel: string | null;
  cumulativeMicro: string | null;
  signer: string;
}

export interface Countersignature extends CountersignatureFields {
  signature: string;
}

/**
 * The gateway's own clock for one request (`cusp.timing.v1`), signed with its countersigning key. It names the receipt
 * and the request it timed, so it cannot be moved to another answer. Unix milliseconds by the gateway's clock:
 * accepted (the request arrived), dispatched (sent to the node), first and last token relayed, done (settled).
 */
export interface TimingStatementFields {
  requestId: string;
  receiptHash: string;
  requestHash: string;
  provider: string;
  acceptedAt: number;
  dispatchedAt: number;
  firstTokenAt: number | null;
  lastTokenAt: number | null;
  doneAt: number;
  signer: string;
}

export interface TimingStatement extends TimingStatementFields {
  signature: string;
}

/** A 32-byte ed25519 seed. Solana keypair files carry it as `secretKey[0..32]`. */
export interface Ed25519Seed {
  seed: Uint8Array;
}

const enc = (s: string) => new TextEncoder().encode(s);

export function publicKeyOf(key: Ed25519Seed): string {
  return encodeBase58(ed25519.getPublicKey(key.seed));
}

export function seedFromSecretKey(secretKey: Uint8Array | number[]): Ed25519Seed {
  return { seed: Uint8Array.from(secretKey).slice(0, 32) };
}

export function randomNonceHex(bytes = 16): string {
  return bytesToHex(randomBytes(bytes));
}

export function signDetached(key: Ed25519Seed, message: Uint8Array): string {
  return bytesToHex(ed25519.sign(message, key.seed));
}

export function verifyDetached(signerBase58: string, message: Uint8Array, signatureHex: string): boolean {
  try {
    const pk = decodeBase58(signerBase58);
    if (pk.length !== 32 || !/^[0-9a-f]{128}$/.test(signatureHex)) return false;
    return ed25519.verify(hexToBytes(signatureHex), message, pk);
  } catch {
    return false;
  }
}

export function sha256Hex(data: Uint8Array | string): string {
  return bytesToHex(sha256(typeof data === "string" ? enc(data) : data));
}

export function receiptV1Message(r: ReceiptV1): Uint8Array {
  return enc(`${RECEIPT_V1_DOMAIN}\n${canonicalJson(r)}`);
}

export function receiptV1Hash(r: ReceiptV1): string {
  return sha256Hex(receiptV1Message(r));
}

export function signReceiptV1(key: Ed25519Seed, receipt: ReceiptV1): SignedReceiptV1 {
  return { receipt, signature: signDetached(key, receiptV1Message(receipt)) };
}

export function countersignMessage(c: CountersignatureFields): Uint8Array {
  return enc(`${COUNTERSIGN_V1_DOMAIN}\n${canonicalJson(c)}`);
}

export function countersign(key: Ed25519Seed, fields: Omit<CountersignatureFields, "signer">): Countersignature {
  const full: CountersignatureFields = { ...fields, signer: publicKeyOf(key) };
  return { ...full, signature: signDetached(key, countersignMessage(full)) };
}

export function verifyCountersignature(c: Countersignature): boolean {
  const { signature, ...fields } = c;
  return verifyDetached(c.signer, countersignMessage(fields), signature);
}

export function timingStatementMessage(t: TimingStatementFields): Uint8Array {
  return enc(`${TIMING_V1_DOMAIN}\n${canonicalJson(t)}`);
}

export function signTimingStatement(key: Ed25519Seed, fields: Omit<TimingStatementFields, "signer">): TimingStatement {
  const full: TimingStatementFields = { ...fields, signer: publicKeyOf(key) };
  return { ...full, signature: signDetached(key, timingStatementMessage(full)) };
}

export function verifyTimingStatement(t: TimingStatement): boolean {
  const { signature, ...fields } = t;
  return verifyDetached(t.signer, timingStatementMessage(fields), signature);
}

const isTime = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;

/**
 * Whether a receipt's signed timing holds together: received, then first token, then last token, and the same
 * durations as its `ttftMs` and `latencyMs` (1 ms of rounding allowed). The problem in plain words, null when it holds,
 * undefined when the receipt carries no timing.
 */
export function receiptTimingProblem(r: ReceiptV1): string | null | undefined {
  const t = r.timing;
  if (t === undefined) return undefined;
  if (!t || !isTime(t.receivedAt)) return "the time the request was received is missing";
  const { receivedAt, firstTokenAt: first, lastTokenAt: last } = t;
  if ((first === null) !== (last === null)) return "only one of first and last token times is given";
  if (first === null || last === null) return null;
  if (!isTime(first) || !isTime(last)) return "a token time is not a whole number of milliseconds";
  if (first < receivedAt) return "the first token is timed before the request was received";
  if (last < first) return "the last token is timed before the first";
  if (Math.abs(first - receivedAt - r.ttftMs) > 1) return `time to first token is ${r.ttftMs} ms, but the times give ${first - receivedAt} ms`;
  if (last - receivedAt > r.latencyMs + 1) return `total time is ${r.latencyMs} ms, but the last token came ${last - receivedAt} ms after the request`;
  return null;
}

/** The chat request fields that determine the output, after the gateway applied its defaults (including `seed`). */
export interface HashedRequest {
  model: string;
  messages: unknown;
  tools?: unknown;
  tool_choice?: unknown;
  response_format?: unknown;
  max_tokens?: number | null;
  temperature?: number | null;
  top_p?: number | null;
  top_k?: number | null;
  seed?: number | null;
  stop?: unknown;
}

export function requestHashV1(body: HashedRequest): string {
  return sha256Hex(
    canonicalJson({
      model: body.model,
      messages: body.messages,
      tools: body.tools ?? null,
      tool_choice: body.tool_choice ?? null,
      response_format: body.response_format ?? null,
      max_tokens: body.max_tokens ?? null,
      temperature: body.temperature ?? null,
      top_p: body.top_p ?? null,
      top_k: body.top_k ?? null,
      seed: body.seed ?? null,
      stop: body.stop ?? null,
    }),
  );
}

/** The fully assembled assistant message, as in a non-streaming response. */
export interface AssembledResponse {
  content: string | null;
  reasoning?: string | null;
  tool_calls?: unknown[] | null;
  finish_reason: string | null;
}

export function responseHashV1(r: AssembledResponse): string {
  return sha256Hex(canonicalJson({ content: r.content ?? null, reasoning: r.reasoning ?? null, tool_calls: r.tool_calls ?? null, finish_reason: r.finish_reason ?? null }));
}

export interface CheckResult {
  ok: boolean;
  checks: { name: string; ok: boolean; detail?: string }[];
}

export interface ReceiptV1Expectations {
  /** Receipt keys registered for `receipt.provider` on chain. */
  registeredSigners?: string[];
  provider?: string;
  model?: string;
  manifestRoot?: string;
  requestHash?: string;
  response?: AssembledResponse;
  requestId?: string;
}

/** Verify a v1 receipt's signature and, where given, that it matches the chain, the listing and the bytes relayed. */
export function verifyReceiptV1(signed: SignedReceiptV1, expect: ReceiptV1Expectations = {}): CheckResult {
  const r = signed.receipt;
  const checks: CheckResult["checks"] = [];
  checks.push({ name: "version", ok: r.v === 1 });
  checks.push({ name: "signature", ok: verifyDetached(r.signer, receiptV1Message(r), signed.signature) });
  if (expect.registeredSigners) checks.push({ name: "registered signer", ok: expect.registeredSigners.includes(r.signer), detail: r.signer });
  if (expect.provider !== undefined) checks.push({ name: "provider", ok: expect.provider === r.provider, detail: r.provider });
  if (expect.requestId !== undefined) checks.push({ name: "request id", ok: expect.requestId === r.requestId });
  if (expect.model !== undefined) checks.push({ name: "model", ok: expect.model === r.model, detail: r.model });
  if (expect.manifestRoot !== undefined) checks.push({ name: "manifest", ok: expect.manifestRoot === r.manifestRoot, detail: r.manifestRoot });
  if (expect.requestHash !== undefined) checks.push({ name: "request", ok: expect.requestHash === r.requestHash });
  if (expect.response !== undefined) checks.push({ name: "response", ok: responseHashV1(expect.response) === r.responseHash });
  const counts = [r.promptTokens, r.completionTokens, r.cachedTokens, r.reasoningTokens];
  checks.push({ name: "token counts", ok: counts.every((n) => Number.isInteger(n) && n >= 0) && r.cachedTokens <= r.promptTokens });
  const timing = receiptTimingProblem(r);
  if (timing !== undefined) checks.push({ name: "timing", ok: timing === null, ...(timing ? { detail: timing } : {}) });
  return { ok: checks.every((c) => c.ok), checks };
}

/** Base64 of the JSON, for a header. */
export function encodeB64Json(value: unknown): string {
  const bytes = enc(JSON.stringify(value));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function decodeB64Json<T>(s: string): T {
  const bin = atob(s);
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))) as T;
}
