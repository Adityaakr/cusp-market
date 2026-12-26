/**
 * The passkey wallet: a Solana key made from a passkey. The passkey's PRF extension answers a fixed question (the
 * salt below) with the same 32 secret bytes every time, on every device the passkey syncs to; those bytes become the
 * key. So the same passkey always opens the same address, and nothing secret is ever stored: this browser keeps only
 * the public address and the passkey's id, to name the wallet and to ask for the right passkey.
 *
 * PRF_SALT, the derivation and the relying party id decide the address. Changing any of them gives every user a
 * different, empty wallet, so they are frozen (passkey.test.mts pins them).
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base58Encode, keypairFromSecret, randomBytes, utf8, type KeyPair } from "./crypto";

/** What the passkey is asked: SHA-256 of a fixed text. */
export const PRF_SALT: Uint8Array = sha256(utf8("cusp.fi passkey wallet v1"));

/** The wallet's key from the passkey's 32-byte answer. */
export function walletFromPrf(prf: Uint8Array): KeyPair {
  if (prf.length !== 32) throw new Error("The passkey gave an answer of the wrong size.");
  return keypairFromSecret(hkdf(sha256, prf, utf8("cusp.fi"), utf8("solana ed25519 seed v1"), 32));
}

/** The site a passkey belongs to: cusp.fi for it and its subdomains, so they share one wallet; else the host itself. */
export function relyingPartyId(hostname: string): string {
  return hostname === "cusp.fi" || hostname.endsWith(".cusp.fi") ? "cusp.fi" : hostname;
}

export type PasskeyProblem = "unsupported" | "cancelled" | "wrong-passkey" | "changed" | "failed";

export class PasskeyError extends Error {
  readonly problem: PasskeyProblem;
  constructor(problem: PasskeyProblem, message: string) {
    super(message);
    this.name = "PasskeyError";
    this.problem = problem;
  }
}

const unsupported = () => new PasskeyError("unsupported", "This passkey cannot make a wallet. Passkeys saved in iCloud Keychain, Google Password Manager or a recent security key can.");

/** Plain words for what the browser said about a passkey request. */
export function passkeyProblem(e: unknown): PasskeyError {
  if (e instanceof PasskeyError) return e;
  const name = (e as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "AbortError") return new PasskeyError("cancelled", "The passkey request was closed or timed out. Nothing was signed; try again.");
  if (name === "NotSupportedError" || name === "ConstraintError") return unsupported();
  if (name === "SecurityError") return new PasskeyError("failed", "Passkeys do not work on this address. Open CUSP at https://cusp.fi.");
  return new PasskeyError("failed", "The passkey did not answer. Try again.");
}

/** What this browser remembers of the last passkey wallet. Neither value is secret. */
export type PasskeyHint = { address: string; credentialId: string };
const HINT_KEY = "cusp.passkey";

export function readPasskeyHint(storage: Pick<Storage, "getItem"> = window.localStorage): PasskeyHint | null {
  try {
    const h = JSON.parse(storage.getItem(HINT_KEY) ?? "null") as Partial<PasskeyHint> | null;
    return h && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(h.address ?? "") && /^[A-Za-z0-9_-]+$/.test(h.credentialId ?? "") ? { address: h.address!, credentialId: h.credentialId! } : null;
  } catch {
    return null;
  }
}

export function savePasskeyHint(h: PasskeyHint, storage: Pick<Storage, "setItem"> = window.localStorage): void {
  storage.setItem(HINT_KEY, JSON.stringify({ address: h.address, credentialId: h.credentialId }));
}

const b64url = (b: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
/** A copy the WebAuthn types accept. */
const bytes = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b);

type Prf = { enabled?: boolean; results?: { first?: BufferSource } };
const prfOf = (c: PublicKeyCredential): Prf | undefined => (c.getClientExtensionResults() as { prf?: Prf }).prf;
const prfBytes = (p: Prf | undefined): Uint8Array | null => {
  const f = p?.results?.first;
  return f ? (ArrayBuffer.isView(f) ? new Uint8Array(f.buffer, f.byteOffset, f.byteLength).slice() : new Uint8Array(f).slice()) : null;
};

/** False when this browser says it cannot make a wallet from a passkey; true when it can or does not say. */
export async function passkeysMayWork(): Promise<boolean> {
  if (typeof window === "undefined" || !window.isSecureContext || typeof window.PublicKeyCredential !== "function" || !navigator.credentials) return false;
  try {
    const caps = await (window.PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> }).getClientCapabilities?.();
    return caps?.["extension:prf"] !== false;
  } catch {
    return true;
  }
}

/** Saves a new passkey. The wallet comes from `openPasskey` with its id: that also proves the passkey brings it back. */
export async function createPasskey(): Promise<{ credentialId: string; userId: Uint8Array }> {
  // A new random user id each time: a passkey saved under an id that exists replaces that one, and its wallet with it.
  const userId = randomBytes(32);
  const name = `CUSP wallet, ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
  let c: PublicKeyCredential | null;
  try {
    c = (await navigator.credentials.create({
      publicKey: {
        rp: { id: relyingPartyId(window.location.hostname), name: "CUSP" },
        user: { id: bytes(userId), name, displayName: name },
        challenge: bytes(randomBytes(32)),
        pubKeyCredParams: [-8, -7, -257].map((alg) => ({ type: "public-key" as const, alg })),
        // User verification is always required: an authenticator answers PRF differently with and without it.
        authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
        attestation: "none",
        extensions: { prf: { eval: { first: bytes(PRF_SALT) } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch (e) {
    throw passkeyProblem(e);
  }
  if (!c) throw new PasskeyError("failed", "The passkey was not saved. Try again.");
  const prf = prfOf(c);
  const credentialId = b64url(c.rawId);
  if (!prf?.enabled && !prfBytes(prf)) {
    forgetPasskey(credentialId);
    throw unsupported();
  }
  return { credentialId, userId };
}

/**
 * Asks for a passkey and returns its wallet: the one named, or any CUSP passkey the person picks. With `expect`, a
 * passkey that opens another address is refused.
 */
export async function openPasskey(o: { credentialId?: string; expect?: string } = {}): Promise<{ wallet: KeyPair; credentialId: string }> {
  let c: PublicKeyCredential | null;
  try {
    c = (await navigator.credentials.get({
      publicKey: {
        rpId: relyingPartyId(window.location.hostname),
        challenge: bytes(randomBytes(32)),
        allowCredentials: o.credentialId ? [{ type: "public-key", id: unb64url(o.credentialId) }] : [],
        userVerification: "required",
        extensions: { prf: { eval: { first: bytes(PRF_SALT) } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch (e) {
    throw passkeyProblem(e);
  }
  if (!c) throw new PasskeyError("failed", "The passkey did not answer. Try again.");
  const prf = prfBytes(prfOf(c));
  if (!prf) throw unsupported();
  const wallet = walletFromPrf(prf);
  prf.fill(0);
  if (o.expect && wallet.address !== o.expect) {
    wipe(wallet);
    throw new PasskeyError("wrong-passkey", "That passkey opens a different wallet. Nothing was signed.");
  }
  return { wallet, credentialId: b64url(c.rawId) };
}

/** Overwrites a key that is no longer needed. */
export function wipe(k: KeyPair | null | undefined): void {
  k?.secret.fill(0);
}

type Signals = {
  signalCurrentUserDetails?: (o: { rpId: string; userId: string; name: string; displayName: string }) => Promise<void>;
  signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void>;
};
const signals = () => window.PublicKeyCredential as unknown as Signals;

/** Names the saved passkey after its address, so two wallets can be told apart. Not every password manager listens. */
export function namePasskey(userId: Uint8Array, address: string): void {
  const name = `CUSP wallet ${address.slice(0, 4)}…${address.slice(-4)}`;
  void signals().signalCurrentUserDetails?.({ rpId: relyingPartyId(window.location.hostname), userId: b64url(bytes(userId).buffer), name, displayName: name })?.catch(() => {});
}

/** Tells the password manager a passkey is of no use, so it can stop offering it. Only for one that made no wallet. */
function forgetPasskey(credentialId: string): void {
  void signals().signalUnknownCredential?.({ rpId: relyingPartyId(window.location.hostname), credentialId })?.catch(() => {});
}

/** The key other Solana wallets import: base58 of the 32-byte seed followed by the 32-byte public key. */
export function exportKey(k: KeyPair): string {
  const all = new Uint8Array(64);
  all.set(k.secret.subarray(0, 32), 0);
  all.set(k.publicKey, 32);
  const out = base58Encode(all);
  all.fill(0);
  return out;
}
