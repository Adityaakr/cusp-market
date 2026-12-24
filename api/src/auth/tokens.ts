/**
 * Wallet sign-in and API keys.
 *
 * Sign-in is stateless: the challenge carries an HMAC of its own message, the wallet signs the message (Solana
 * `signMessage`), and verify checks both, then issues a session token (`v1.<payload>.<hmac>`). The caller uses up each
 * challenge once (`signin_nonces`) and refuses sessions older than the account's last sign-out. API keys are random
 * (`cusp_sk_…`), shown once and stored as their SHA-256.
 */
import { decodeBase58, encodeBase58 } from "@cusp/sdk/base58";
import { verifyDetached } from "@cusp/sdk/receipt-v1";

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

export async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

export const SIGNIN_TTL_SECS = 600;
export const SESSION_TTL_SECS = 7 * 86_400;

export interface Challenge {
  message: string;
  token: string;
  expiresAt: number;
}

export function isPubkey(s: unknown): s is string {
  if (typeof s !== "string" || s.length < 32 || s.length > 44) return false;
  try {
    return decodeBase58(s).length === 32;
  } catch {
    return false;
  }
}

/** The SIWS chain id for a cluster name (Phantom accepts mainnet, devnet, testnet and localnet). */
const SIWS_CHAINS = new Set(["mainnet", "devnet", "testnet", "localnet"]);

/**
 * A Sign In With Solana message (EIP-4361 field order, as Phantom's parser requires): domain line, address, statement,
 * then URI, Version, Chain ID, Nonce, Issued At, Expiration Time. `origin` is the page asking (its host is the domain,
 * so the wallet shows no mismatch); the HMAC token binds the exact text.
 */
export async function makeChallenge(secret: string, wallet: string, origin: string, cluster = "devnet", now = Math.floor(Date.now() / 1000)): Promise<Challenge> {
  const nonce = encodeBase58(crypto.getRandomValues(new Uint8Array(16)));
  const expiresAt = now + SIGNIN_TTL_SECS;
  const uri = /^https?:\/\//.test(origin) ? origin : `https://${origin}`;
  const domain = new URL(uri).host;
  const message = [
    `${domain} wants you to sign in with your Solana account:`,
    wallet,
    "",
    "Sign in to CUSP.",
    "",
    `URI: ${uri}`,
    "Version: 1",
    `Chain ID: ${SIWS_CHAINS.has(cluster) ? cluster : "devnet"}`,
    `Nonce: ${nonce}`,
    `Issued At: ${new Date(now * 1000).toISOString()}`,
    `Expiration Time: ${new Date(expiresAt * 1000).toISOString()}`,
  ].join("\n");
  return { message, token: b64url(await hmac(secret, `signin\n${message}`)), expiresAt };
}

/**
 * The origin to name in a sign-in message: the requesting page's Origin when it is one of ours (SIGNIN_ORIGINS, comma
 * separated, plus any localhost port), else SIGNIN_DOMAIN or the gateway's own host. An unlisted page gets a message for
 * another domain, so the wallet warns its user.
 */
export function signinOrigin(originHeader: string | null | undefined, allowed: string | undefined, fallbackHost: string): string {
  const o = (originHeader ?? "").trim().replace(/\/$/, "");
  if (o) {
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(o)) return o;
    const list = (allowed ?? "").split(",").map((x) => x.trim().replace(/\/$/, "")).filter(Boolean);
    if (list.includes(o)) return o;
  }
  return /^https?:\/\//.test(fallbackHost) ? fallbackHost : `https://${fallbackHost}`;
}

/** `id` names the challenge: the caller must accept each one once. */
export type SigninCheck = { ok: true; wallet: string; id: string } | { ok: false; reason: string };

export async function verifySignin(secret: string, input: { message?: unknown; token?: unknown; signature?: unknown }, now = Math.floor(Date.now() / 1000)): Promise<SigninCheck> {
  const { message, token, signature } = input;
  if (typeof message !== "string" || typeof token !== "string" || typeof signature !== "string") return { ok: false, reason: "message, token and signature are required" };
  const expect = await hmac(secret, `signin\n${message}`);
  let got: Uint8Array;
  try {
    got = unb64url(token);
  } catch {
    return { ok: false, reason: "bad token" };
  }
  if (!timingSafeEqual(expect, got)) return { ok: false, reason: "challenge not issued by this gateway" };
  const lines = message.split("\n");
  const wallet = lines[1] ?? "";
  const exp = Date.parse((lines.find((l) => l.startsWith("Expiration Time: ")) ?? "").slice(17)) / 1000;
  if (!isPubkey(wallet)) return { ok: false, reason: "bad wallet" };
  if (!(exp > now)) return { ok: false, reason: "challenge expired" };
  // Wallets return a base58 or hex signature; accept both.
  let sigHex = signature;
  if (!/^[0-9a-f]{128}$/.test(signature)) {
    try {
      sigHex = hex(decodeBase58(signature));
    } catch {
      return { ok: false, reason: "bad signature encoding" };
    }
  }
  if (!verifyDetached(wallet, enc.encode(message), sigHex)) return { ok: false, reason: "signature does not match the wallet" };
  return { ok: true, wallet, id: await sha256Hex(message) };
}

export interface Session {
  sub: string;
  exp: number;
  /** Issued at, unix ms: compared with the account's last sign-out. */
  iat: number;
}

export async function issueSession(secret: string, sub: string, now = Math.floor(Date.now() / 1000), iat = Date.now()): Promise<{ token: string; expiresAt: number }> {
  const payload = b64url(enc.encode(JSON.stringify({ sub, exp: now + SESSION_TTL_SECS, iat })));
  const mac = b64url(await hmac(secret, `session\n${payload}`));
  return { token: `v1.${payload}.${mac}`, expiresAt: now + SESSION_TTL_SECS };
}

export async function readSession(secret: string, token: string, now = Math.floor(Date.now() / 1000)): Promise<Session | null> {
  const [v, payload, mac] = token.split(".");
  if (v !== "v1" || !payload || !mac) return null;
  const expect = await hmac(secret, `session\n${payload}`);
  let got: Uint8Array;
  try {
    got = unb64url(mac);
  } catch {
    return null;
  }
  if (!timingSafeEqual(expect, got)) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(unb64url(payload))) as Partial<Session>;
    if (typeof s.sub !== "string" || typeof s.exp !== "number" || s.exp <= now) return null;
    // Tokens from before `iat` was added: their age follows from the expiry.
    return { sub: s.sub, exp: s.exp, iat: s.iat ?? (s.exp - SESSION_TTL_SECS) * 1000 };
  } catch {
    return null;
  }
}

export const API_KEY_PREFIX = "cusp_sk_";

export function newApiKey(): string {
  return API_KEY_PREFIX + encodeBase58(crypto.getRandomValues(new Uint8Array(24)));
}

export function looksLikeApiKey(s: string): boolean {
  return s.startsWith(API_KEY_PREFIX) && s.length >= API_KEY_PREFIX.length + 30 && s.length <= API_KEY_PREFIX.length + 40;
}
