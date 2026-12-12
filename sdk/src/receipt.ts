import { PublicKey } from "@solana/web3.js";

import { RECEIPT_DOMAIN } from "./constants";
import { bytesToHex, hexToBytes, sha256Hex, sign, SigningKey, verify } from "./crypto";

/**
 * Proof of which model served a request. The provider node signs one per request with the receipt key it
 * registered on chain; the buyer checks it against the chain and against its own request and response.
 */
export interface ServeReceipt {
  /** Provider account (PDA) on chain. */
  provider: string;
  /** Receipt signing key; must be one of the provider's registered `receipt_signers`. */
  signer: string;
  block: string | null;
  channel: string | null;
  /** Registered model id the node says it ran. */
  model: string;
  /** Hex sha256 of the weights the node says it loaded; must equal the model registry's reference. */
  weightsHash: string;
  /** Hex sha256 of the canonical request body (see `requestHash`). */
  requestHash: string;
  /** Hex sha256 of the response text. */
  responseHash: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  servedAt: number;
  /** Random hex, so identical requests get distinct receipts. */
  nonce: string;
}

export interface SignedReceipt {
  receipt: ServeReceipt;
  /** Hex ed25519 signature over `receiptMessage(receipt)`. */
  signature: string;
}

/** Stable JSON: keys sorted at every level, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(",")}}`;
}

export function receiptMessage(r: ServeReceipt): Uint8Array {
  return new TextEncoder().encode(`${RECEIPT_DOMAIN}\n${canonicalJson(r)}`);
}

/** Hash of the parts of a chat request that determine the output. */
export function requestHash(body: { model: string; messages: unknown; max_tokens?: number | null; temperature?: number | null; seed?: number | null }): string {
  return sha256Hex(canonicalJson({ model: body.model, messages: body.messages, max_tokens: body.max_tokens ?? null, temperature: body.temperature ?? null, seed: body.seed ?? null }));
}

export function responseHash(text: string): string {
  return sha256Hex(text);
}

export function signReceipt(key: SigningKey, receipt: ServeReceipt): SignedReceipt {
  return { receipt, signature: bytesToHex(sign(key, receiptMessage(receipt))) };
}

/** Base64 of the receipt JSON, for a response header. Works in browsers and Node. */
export function encodeReceipt(r: SignedReceipt): string {
  const bytes = new TextEncoder().encode(JSON.stringify(r));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function decodeReceipt(s: string): SignedReceipt {
  const bin = atob(s);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as SignedReceipt;
}

export interface ReceiptCheck {
  ok: boolean;
  /** Each check that ran, with its result. */
  checks: { name: string; ok: boolean; detail?: string }[];
}

export interface ReceiptExpectations {
  /** The provider's registered receipt signers, read from chain (`ProviderView.receiptSigners`). */
  receiptSigners?: PublicKey[];
  /** The model registry's reference weights hash, hex. */
  weightsHash?: string;
  model?: string;
  requestHash?: string;
  responseText?: string;
}

/** Verify a receipt's signature and, where given, that it matches the chain and the request the buyer sent. */
export function verifyReceipt(signed: SignedReceipt, expect: ReceiptExpectations = {}): ReceiptCheck {
  const r = signed.receipt;
  const checks: ReceiptCheck["checks"] = [];
  const sigOk = verify(new PublicKey(r.signer), receiptMessage(r), hexToBytes(signed.signature));
  checks.push({ name: "signature", ok: sigOk });
  if (expect.receiptSigners) checks.push({ name: "registered signer", ok: expect.receiptSigners.some((k) => k.toBase58() === r.signer), detail: r.signer });
  if (expect.weightsHash !== undefined) checks.push({ name: "reference weights", ok: expect.weightsHash === r.weightsHash, detail: r.weightsHash });
  if (expect.model !== undefined) checks.push({ name: "model", ok: expect.model === r.model, detail: r.model });
  if (expect.requestHash !== undefined) checks.push({ name: "request", ok: expect.requestHash === r.requestHash });
  if (expect.responseText !== undefined) checks.push({ name: "response", ok: responseHash(expect.responseText) === r.responseHash });
  checks.push({ name: "token count", ok: r.totalTokens === r.promptTokens + r.completionTokens });
  return { ok: checks.every((c) => c.ok), checks };
}
