import { randomBytes } from "@noble/hashes/utils";
import { PublicKey } from "@solana/web3.js";

import { HEADERS, REQUEST_DOMAIN } from "./constants";
import { bytesToHex, hexToBytes, sha256Hex, sign, verify, type SigningKey } from "./crypto";

/**
 * Signed gateway requests. A request that spends from a channel must be signed by that channel's voucher signer:
 * the same key that signs vouchers, so a self-custody buyer needs no second credential. The signature covers the
 * method, path, owner, pinned channel, body hash, a timestamp and a nonce, so it cannot be moved to another request
 * or replayed.
 *
 *   x-cusp-auth: v1 signer=<base58> ts=<unix seconds> nonce=<hex> sig=<hex ed25519>
 */
export interface RequestAuthFields {
  method: string;
  /** URL path only, e.g. `/v1/chat/completions`. */
  path: string;
  owner: string;
  /** The `x-cusp-channel` pin, or null. */
  channel: string | null;
  body: string;
  ts: number;
  nonce: string;
}

export function requestAuthMessage(f: RequestAuthFields): Uint8Array {
  const lines = [REQUEST_DOMAIN, f.method.toUpperCase(), f.path, f.owner, f.channel ?? "-", String(f.ts), f.nonce, sha256Hex(f.body)];
  return new TextEncoder().encode(lines.join("\n"));
}

function randomNonce(): string {
  return bytesToHex(randomBytes(16));
}

/** The `x-cusp-auth` header value for a request. `now` is unix seconds (for tests). */
export function signRequest(key: SigningKey, req: Omit<RequestAuthFields, "ts" | "nonce">, now = Math.floor(Date.now() / 1000), nonce = randomNonce()): string {
  const sig = sign(key, requestAuthMessage({ ...req, ts: now, nonce }));
  return `v1 signer=${key.publicKey.toBase58()} ts=${now} nonce=${nonce} sig=${bytesToHex(sig)}`;
}

export interface ParsedRequestAuth {
  signer: PublicKey;
  ts: number;
  nonce: string;
  sig: string;
}

export function parseRequestAuth(header: string | undefined | null): ParsedRequestAuth | null {
  if (!header) return null;
  const parts = header.trim().split(/\s+/);
  if (parts[0] !== "v1") return null;
  const kv = new Map(parts.slice(1).map((p) => p.split("=", 2) as [string, string]));
  const signer = kv.get("signer");
  const ts = Number(kv.get("ts"));
  const nonce = kv.get("nonce") ?? "";
  const sig = kv.get("sig") ?? "";
  if (!signer || !Number.isInteger(ts) || !/^[0-9a-f]{16,64}$/.test(nonce) || !/^[0-9a-f]{128}$/.test(sig)) return null;
  try {
    return { signer: new PublicKey(signer), ts, nonce, sig };
  } catch {
    return null;
  }
}

/** Requests signed more than this far from the gateway's clock are refused. */
export const REQUEST_AUTH_MAX_SKEW_SECS = 120;

export type RequestAuthResult = { ok: true; signer: PublicKey; nonce: string; ts: number } | { ok: false; reason: string };

/**
 * Check a request's signature and freshness. It does not check replay (the caller keeps the nonce cache) or that
 * the signer controls a channel of the owner (the caller reads the channels).
 */
export function verifyRequestAuth(header: string | undefined | null, req: Omit<RequestAuthFields, "ts" | "nonce">, now = Math.floor(Date.now() / 1000), maxSkew = REQUEST_AUTH_MAX_SKEW_SECS): RequestAuthResult {
  const a = parseRequestAuth(header);
  if (!a) return { ok: false, reason: `send ${HEADERS.auth}: a request signed by your channel's session key (CuspSession in @cusp/sdk/session does this)` };
  if (Math.abs(now - a.ts) > maxSkew) return { ok: false, reason: `request signed at ${a.ts}, ${now - a.ts}s from the gateway clock; the limit is ${maxSkew}s` };
  const ok = verify(a.signer, requestAuthMessage({ ...req, ts: a.ts, nonce: a.nonce }), hexToBytes(a.sig));
  if (!ok) return { ok: false, reason: "request signature does not verify" };
  return { ok: true, signer: a.signer, nonce: a.nonce, ts: a.ts };
}
