/**
 * Session mode (docs/spec.md section 7): the buyer's own session key is the leg-1 channel's `authorized_signer`, so
 * CUSP can never take more than the buyer signed. Wire, as `api/src/payments/session-mode.ts` reads it:
 *
 *   x-cusp-channel: <channel PDA>
 *   x-cusp-voucher: base64url JSON { channel, cumulative, expiresAt: "0", signer, signature }
 *   x-cusp-auth:    v1 signer=<session key> ts=… nonce=… sig=…   over (method, path, owner = channel, channel, body)
 *
 * Receipt before voucher: request N carries the voucher for everything billed through N−1. The gateway serves N on
 * a per-channel credit of about one request, and returns N's receipt with a countersignature naming the new
 * cumulative. `CuspSession` checks that receipt and that the cumulative grew by exactly what N was billed before it
 * signs anything more; a failed check halts the session, so nothing further is signed.
 *
 * Web3-free: the Foundation voucher payload is built from base58 bytes directly.
 */
import { CuspApi, CuspCheckError, type ChatRequest, type ChatResult, type CuspApiOptions, type RequestContext, type StreamResult } from "./api";
import { decodeBase58 } from "./base58";
import { publicKeyOf, randomNonceHex, sha256Hex, signDetached, type CheckResult, type Ed25519Seed } from "./receipt-v1";
import type { CuspMeta } from "./response";

export const CHANNEL_HEADER = "x-cusp-channel";
export const VOUCHER_HEADER = "x-cusp-voucher";
export const AUTH_HEADER = "x-cusp-auth";
/** Domain of the `x-cusp-auth` request signature (same as `sdk/src/request-auth.ts`). */
export const REQUEST_DOMAIN = "CUSP-REQUEST";

const VOUCHER_MAGIC = [0x56, 0x01];

/** A Foundation payment-channel voucher, as JSON. */
export interface ChannelVoucher {
  channel: string;
  /** Cumulative base units (micro-USDC), decimal string. */
  cumulative: string;
  expiresAt: string;
  signer: string;
  /** Hex ed25519 over `voucherPayload`. */
  signature: string;
}

/** The 50 signed bytes: magic `56 01` || channel || cumulative (u64 LE) || expires_at (i64 LE, 0 = never). */
export function voucherPayload(channel: string, cumulative: bigint, expiresAt = 0n): Uint8Array {
  const pda = decodeBase58(channel);
  if (pda.length !== 32) throw new RangeError("channel must be a 32-byte base58 address");
  const out = new Uint8Array(50);
  out.set(VOUCHER_MAGIC, 0);
  out.set(pda, 2);
  const v = new DataView(out.buffer);
  v.setBigUint64(34, cumulative, true);
  v.setBigInt64(42, expiresAt, true);
  return out;
}

export function signChannelVoucher(key: Ed25519Seed, channel: string, cumulative: bigint, expiresAt = 0n): ChannelVoucher {
  return { channel, cumulative: cumulative.toString(), expiresAt: expiresAt.toString(), signer: publicKeyOf(key), signature: signDetached(key, voucherPayload(channel, cumulative, expiresAt)) };
}

const b64url = (s: string) => {
  let bin = "";
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export function encodeVoucherHeader(v: ChannelVoucher): string {
  return b64url(JSON.stringify(v));
}

/** The `x-cusp-auth` header for a request body (owner = channel in session mode). */
export function signSessionRequest(key: Ed25519Seed, req: RequestContext & { channel: string }, now = Math.floor(Date.now() / 1000), nonce = randomNonceHex()): string {
  const msg = [REQUEST_DOMAIN, req.method.toUpperCase(), req.path, req.channel, req.channel, String(now), nonce, sha256Hex(req.body)].join("\n");
  return `v1 signer=${publicKeyOf(key)} ts=${now} nonce=${nonce} sig=${signDetached(key, new TextEncoder().encode(msg))}`;
}

/** What a session remembers between requests. Persist it so a restart never re-signs or forgets a bill. */
export interface SessionState {
  channel: string;
  /** Cumulative micro-USDC the buyer has accepted (checked receipts) and will sign in the next voucher. */
  acceptedMicro: string;
  /** Requests accepted so far. */
  requests: number;
  /** Set when a check failed: the session signs nothing more. */
  halted: string | null;
}

export interface SessionStore {
  load(channel: string): Promise<SessionState | null> | SessionState | null;
  save(state: SessionState): Promise<void> | void;
}

export class MemorySessionStore implements SessionStore {
  private m = new Map<string, SessionState>();
  load(channel: string) {
    const s = this.m.get(channel);
    return s ? { ...s } : null;
  }
  save(s: SessionState) {
    this.m.set(s.channel, { ...s });
  }
}

export interface CuspSessionOptions extends Omit<CuspApiOptions, "sign" | "apiKey" | "strict"> {
  /** The leg-1 channel PDA (base58), opened with this session key as `authorized_signer`. */
  channel: string;
  /** The session key (32-byte ed25519 seed). */
  sessionKey: Ed25519Seed;
  /** The channel's deposit; the session never signs a cumulative above it. */
  depositMicro?: bigint;
  /** Refuse to accept a single request billed above this (micro-USDC). */
  maxPerRequestMicro?: bigint;
  store?: SessionStore;
}

export class CuspSessionError extends Error {
  constructor(message: string, readonly check?: CheckResult) {
    super(message);
    this.name = "CuspSessionError";
  }
}

export class CuspSession {
  readonly api: CuspApi;
  readonly signer: string;
  private state: SessionState | null = null;
  private readonly store: SessionStore;
  private busy = false;

  constructor(private readonly opts: CuspSessionOptions) {
    this.signer = publicKeyOf(opts.sessionKey);
    this.store = opts.store ?? new MemorySessionStore();
    this.api = new CuspApi({ ...opts, strict: false, sign: (r) => this.headers(r) });
  }

  private async load(): Promise<SessionState> {
    if (!this.state) this.state = (await this.store.load(this.opts.channel)) ?? { channel: this.opts.channel, acceptedMicro: "0", requests: 0, halted: null };
    return this.state;
  }

  /** The state after the last accepted request. */
  async current(): Promise<SessionState> {
    return { ...(await this.load()) };
  }

  /** The voucher for everything accepted so far: the one to hand the settler, or to close with. */
  async voucher(): Promise<ChannelVoucher> {
    const s = await this.load();
    return signChannelVoucher(this.opts.sessionKey, s.channel, BigInt(s.acceptedMicro));
  }

  private async headers(r: RequestContext): Promise<Record<string, string>> {
    const s = await this.load();
    if (s.halted) throw new CuspSessionError(`session halted: ${s.halted}`);
    const cumulative = BigInt(s.acceptedMicro);
    if (this.opts.depositMicro !== undefined && cumulative > this.opts.depositMicro) throw new CuspSessionError("accepted spend is above the deposit; top up the channel");
    return {
      [CHANNEL_HEADER]: s.channel,
      [VOUCHER_HEADER]: encodeVoucherHeader(signChannelVoucher(this.opts.sessionKey, s.channel, cumulative)),
      [AUTH_HEADER]: signSessionRequest(this.opts.sessionKey, { ...r, channel: s.channel }),
    };
  }

  /** Check a finished answer and move the accepted cumulative forward, or halt. */
  private async accept(meta: CuspMeta | null, check: CheckResult): Promise<void> {
    const s = await this.load();
    const checks = [...check.checks];
    const before = BigInt(s.acceptedMicro);
    const cs = meta?.countersignature ?? null;
    let next = before;
    if (meta && cs) {
      const billed = BigInt(cs.billedMicro);
      checks.push({ name: "channel", ok: cs.channel === s.channel, detail: String(cs.channel) });
      checks.push({ name: "cumulative", ok: cs.cumulativeMicro === (before + billed).toString(), detail: `${cs.cumulativeMicro} after ${before} + ${billed}` });
      if (this.opts.maxPerRequestMicro !== undefined) checks.push({ name: "per-request cap", ok: billed <= this.opts.maxPerRequestMicro, detail: String(billed) });
      if (this.opts.depositMicro !== undefined) checks.push({ name: "within deposit", ok: before + billed <= this.opts.depositMicro });
      next = before + billed;
    }
    const ok = check.ok && checks.every((c) => c.ok);
    const billedNothing = !cs && meta?.costMicro === "0";
    if (ok || billedNothing) {
      s.acceptedMicro = next.toString();
      if (ok) s.requests++;
      await this.store.save(s);
      return;
    }
    s.halted = `request ${meta?.requestId ?? "?"} failed: ${checks.filter((c) => !c.ok).map((c) => c.name).join(", ") || "no receipt"}`;
    await this.store.save(s);
    throw new CuspCheckError({ ok: false, checks }, meta);
  }

  private async one<T extends { cusp: CuspMeta | null; check: CheckResult }>(run: () => Promise<T>): Promise<T> {
    if (this.busy) throw new CuspSessionError("one request at a time per session: the next voucher depends on this receipt");
    this.busy = true;
    try {
      const r = await run();
      await this.accept(r.cusp, r.check);
      return r;
    } finally {
      this.busy = false;
    }
  }

  /** A non-streaming chat paid from the channel. Throws `CuspCheckError` (and halts) if the receipt or bill is wrong. */
  chat(request: ChatRequest): Promise<ChatResult> {
    return this.one(() => this.api.chat(request));
  }

  /** A streaming chat paid from the channel; `onChunk` sees each chunk, the receipt is checked at the end. */
  chatStream(request: ChatRequest, onChunk?: Parameters<CuspApi["chatStream"]>[1]): Promise<StreamResult> {
    return this.one(() => this.api.chatStream(request, onChunk));
  }
}
