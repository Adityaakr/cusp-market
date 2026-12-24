/**
 * `x-cusp-auth` for the Worker, wire-compatible with `sdk/src/request-auth.ts` (which needs web3.js): the same
 * message, header and checks, on receipt-v1's noble primitives.
 *
 *   x-cusp-auth: v1 signer=<base58> ts=<unix seconds> nonce=<hex> sig=<hex ed25519>
 *   message = "CUSP-REQUEST" \n METHOD \n path \n owner \n channel|- \n ts \n nonce \n sha256hex(body)
 *
 * Session mode signs with the channel's session key; provider nodes sign `GET /v1/node/vouchers` with their receipt
 * key and their provider authority as owner.
 */
import { decodeBase58 } from "@cusp/sdk/base58";
import { publicKeyOf, sha256Hex, signDetached, verifyDetached, type Ed25519Seed } from "@cusp/sdk/receipt-v1";

export const REQUEST_DOMAIN = "CUSP-REQUEST";
export const AUTH_HEADER = "x-cusp-auth";
export const REQUEST_AUTH_MAX_SKEW_SECS = 120;

export interface RequestAuthFields {
  method: string;
  path: string;
  owner: string;
  channel: string | null;
  body: string;
  ts: number;
  nonce: string;
}

export function requestAuthMessage(f: RequestAuthFields): Uint8Array {
  return new TextEncoder().encode([REQUEST_DOMAIN, f.method.toUpperCase(), f.path, f.owner, f.channel ?? "-", String(f.ts), f.nonce, sha256Hex(f.body)].join("\n"));
}

function randomNonce(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function signRequest(key: Ed25519Seed, req: Omit<RequestAuthFields, "ts" | "nonce">, now = Math.floor(Date.now() / 1000), nonce = randomNonce()): string {
  const sig = signDetached(key, requestAuthMessage({ ...req, ts: now, nonce }));
  return `v1 signer=${publicKeyOf(key)} ts=${now} nonce=${nonce} sig=${sig}`;
}

export interface ParsedRequestAuth {
  signer: string;
  ts: number;
  nonce: string;
  sig: string;
}

export function parseRequestAuth(header: string | undefined | null): ParsedRequestAuth | null {
  if (!header) return null;
  const parts = header.trim().split(/\s+/);
  if (parts[0] !== "v1") return null;
  const kv = new Map(parts.slice(1).map((p) => {
    const i = p.indexOf("=");
    return [p.slice(0, i), p.slice(i + 1)] as [string, string];
  }));
  const signer = kv.get("signer") ?? "";
  const ts = Number(kv.get("ts"));
  const nonce = kv.get("nonce") ?? "";
  const sig = kv.get("sig") ?? "";
  if (!Number.isInteger(ts) || !/^[0-9a-f]{16,64}$/.test(nonce) || !/^[0-9a-f]{128}$/.test(sig)) return null;
  try {
    if (decodeBase58(signer).length !== 32) return null;
  } catch {
    return null;
  }
  return { signer, ts, nonce, sig };
}

export type RequestAuthResult = { ok: true; signer: string; nonce: string; ts: number } | { ok: false; reason: string };

/** Signature and freshness only: the caller keeps the nonce cache and decides whether the signer may act for owner. */
export function verifyRequestAuth(header: string | undefined | null, req: Omit<RequestAuthFields, "ts" | "nonce">, now = Math.floor(Date.now() / 1000), maxSkew = REQUEST_AUTH_MAX_SKEW_SECS): RequestAuthResult {
  const a = parseRequestAuth(header);
  if (!a) return { ok: false, reason: `send ${AUTH_HEADER}: v1 signer=<base58> ts=<unix> nonce=<hex> sig=<hex>` };
  if (Math.abs(now - a.ts) > maxSkew) return { ok: false, reason: `request signed at ${a.ts}, ${now - a.ts}s from the gateway clock; the limit is ${maxSkew}s` };
  if (!verifyDetached(a.signer, requestAuthMessage({ ...req, ts: a.ts, nonce: a.nonce }), a.sig)) return { ok: false, reason: "request signature does not verify" };
  return { ok: true, signer: a.signer, nonce: a.nonce, ts: a.ts };
}
