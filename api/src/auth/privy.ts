/**
 * Email sign-in with Privy. The browser signs in with Privy (an emailed code) and sends its Privy access token here.
 * The gateway checks that token against Privy's published keys for our app, asks Privy (with the app secret) which
 * Solana wallet it made for that user, and the caller then opens the same session a wallet signature would: the
 * account is that wallet's address. The app never says which account it is; it may only say which wallet it expects.
 */
import { ApiError } from "../errors";
import { isPubkey } from "./tokens";

const JWKS = "https://auth.privy.io/api/v1/apps";
const USERS = "https://api.privy.io/v1/users";
const KEYS_TTL_MS = 3_600_000;
/** An unknown key id reloads the keys at most this often, so made-up tokens cannot make the gateway call Privy each time. */
const KEYS_RETRY_MS = 60_000;
const SKEW_SECS = 30;

export interface PrivyConfig {
  appId: string;
  appSecret: string;
}

/** Null unless both the public app ID and the app secret are set: email sign-in is then off. */
export function privyConfig(env: { PRIVY_APP_ID?: string; PRIVY_APP_SECRET?: string }): PrivyConfig | null {
  const appId = env.PRIVY_APP_ID?.trim();
  const appSecret = env.PRIVY_APP_SECRET?.trim();
  return appId && appSecret ? { appId, appSecret } : null;
}

const refused = (message: string) => new ApiError(401, "authentication_error", "signin_failed", message);
const unavailable = () => new ApiError(503, "server_error", "email_signin_unavailable", "Email sign-in is not answering right now. Try again in a moment.");

const unb64url = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (part: string): Record<string, unknown> => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(unb64url(part))) as Record<string, unknown>;

type Jwk = JsonWebKey & { kid?: string };
type Keys = { at: number; keys: Jwk[] };
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** One per isolate. */
export class PrivyVerifier {
  private cached = new Map<string, Keys>();
  constructor(private fetcher: Fetch = (u, i) => fetch(u, i)) {}

  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await this.fetcher(url, { ...init, signal: AbortSignal.timeout(8_000) });
    } catch {
      throw unavailable();
    }
  }

  private async key(appId: string, kid: string, nowMs: number): Promise<Jwk | null> {
    const have = this.cached.get(appId);
    const found = have?.keys.find((k) => k.kid === kid);
    const age = have ? nowMs - have.at : Infinity;
    if (found && age < KEYS_TTL_MS) return found;
    if (have && !found && age < KEYS_RETRY_MS) return null;
    const res = await this.call(`${JWKS}/${encodeURIComponent(appId)}/jwks.json`);
    if (!res.ok) throw unavailable();
    const keys = ((await res.json().catch(() => null)) as { keys?: Jwk[] } | null)?.keys;
    if (!Array.isArray(keys)) throw unavailable();
    this.cached.set(appId, { at: nowMs, keys });
    return keys.find((k) => k.kid === kid) ?? null;
  }

  /** The user a Privy access token names, or a 401. */
  async user(appId: string, token: string, nowMs = Date.now()): Promise<{ id: string; issuedAt: number }> {
    const [h, p, s, extra] = token.split(".");
    let head: Record<string, unknown>;
    let claims: Record<string, unknown>;
    let sig: Uint8Array<ArrayBuffer>;
    try {
      if (!h || !p || !s || extra !== undefined) throw new Error("shape");
      head = json(h);
      claims = json(p);
      sig = unb64url(s);
    } catch {
      throw refused("this is not a Privy access token");
    }
    // The algorithm is ours to choose, never the token's.
    if (head.alg !== "ES256" || typeof head.kid !== "string") throw refused("this is not a Privy access token");
    const jwk = await this.key(appId, head.kid, nowMs);
    if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256") throw refused("this token was not issued for CUSP");
    const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const good = sig.length === 64 && (await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sig, new TextEncoder().encode(`${h}.${p}`)));
    if (!good) throw refused("this token was not issued for CUSP");
    const now = nowMs / 1000;
    if (claims.iss !== "privy.io" || claims.aud !== appId) throw refused("this token was not issued for CUSP");
    if (typeof claims.exp !== "number" || claims.exp <= now - SKEW_SECS) throw refused("the email sign-in expired; sign in with your email again");
    if (typeof claims.iat !== "number" || claims.iat > now + SKEW_SECS) throw refused("this token is not valid yet");
    if (typeof claims.sub !== "string" || !/^did:privy:[A-Za-z0-9]+$/.test(claims.sub)) throw refused("this token names no user");
    return { id: claims.sub, issuedAt: claims.iat };
  }

  /** The Solana wallets Privy made for this user, oldest first. A wallet the user only linked does not count. */
  async wallets(cfg: PrivyConfig, userId: string): Promise<string[]> {
    const res = await this.call(`${USERS}/${encodeURIComponent(userId)}`, {
      headers: { authorization: `Basic ${btoa(`${cfg.appId}:${cfg.appSecret}`)}`, "privy-app-id": cfg.appId },
    });
    if (res.status === 404) throw refused("this email account no longer exists");
    if (!res.ok) {
      console.error(`privy: reading a user answered ${res.status}`);
      throw unavailable();
    }
    const user = (await res.json().catch(() => null)) as { id?: string; linked_accounts?: Record<string, unknown>[] } | null;
    if (!user || user.id !== userId || !Array.isArray(user.linked_accounts)) throw unavailable();
    return user.linked_accounts
      .filter((a) => a.type === "wallet" && a.chain_type === "solana" && a.wallet_client_type === "privy" && a.connector_type === "embedded" && isPubkey(a.address))
      .sort((a, b) => Number(a.wallet_index ?? 0) - Number(b.wallet_index ?? 0))
      .map((a) => a.address as string);
  }

  /** The wallet to open a session for. `expected` is the one the app shows; it must be one of the user's. */
  async signIn(cfg: PrivyConfig, token: string, expected?: string): Promise<{ wallet: string; issuedAt: number }> {
    const u = await this.user(cfg.appId, token);
    const list = await this.wallets(cfg, u.id);
    if (!list.length) throw new ApiError(409, "invalid_request_error", "email_wallet_missing", "The wallet for this email is not ready yet. Try again in a moment.");
    const wallet = expected ? list.find((w) => w === expected) : list[0];
    if (!wallet) throw refused("this wallet does not belong to the signed-in email");
    return { wallet, issuedAt: u.issuedAt };
  }
}
