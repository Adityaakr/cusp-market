/**
 * Paying CUSP for what each request actually cost, over x402 v2 on Solana. Two schemes, one on-chain program:
 *
 *   - `X402Session` (`batch-settlement`, server voucher mode): put a deposit in a payment channel once, then pay each
 *     request with a signature and no transaction. Each answer brings a voucher from CUSP's operator key for the total
 *     charged so far, which the session checks; CUSP collects many vouchers in one transaction, and `refund()` returns
 *     what was not used. For an agent that makes more than a few calls.
 *   - `buildUptoPayment` (`upto`): one request. The ceiling goes into a channel of its own, and the part the answer did
 *     not cost comes back before the answer does. `X402Client` with `scheme: "upto"` uses it.
 *
 * What a session trusts CUSP with: in this mode CUSP's key signs the vouchers, so the most that can be lost is the
 * deposit, never the wallet. Keep deposits small; the session tops up by itself up to `maxEscrowMicro`. It checks each
 * charge against the signed receipt and stops at the first one that does not match. (In session mode, `@cusp/sdk/session`,
 * the buyer signs every voucher instead.)
 *
 * The state is written before anything is sent. Use a store that survives a restart (`X402SessionStore`), or a crash
 * leaves the deposit to be recovered on chain (`requestCloseIx` from `@cusp/sdk/payment-channels`).
 */
import { ComputeBudgetProgram, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, type Keypair } from "@solana/web3.js";

import { CUSP_API_URL, type ChatCompletion, type ChatRequest } from "./api";
import { decodeBase58, encodeBase58 } from "./base58";
import { openIx, topUpIx } from "./payment-channels";
import { decodeB64Json, encodeB64Json, randomNonceHex, signDetached, verifyDetached, type CheckResult } from "./receipt-v1";
import { checkCompletion, type CuspMeta } from "./response";
import { voucherPayload } from "./session";
import { DEFAULT_ASSETS, parsePaymentRequired, X402SpendError, type PaymentRequired, type PaymentResponse, type X402Offer } from "./x402";

const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const AUTHORIZATION_DOMAIN = new TextEncoder().encode("x402-batch-authorization-v2");
const AUTHORIZATION_SECS = 120;
/** How long an unconfirmed deposit may still land: a blockhash is good for about a minute. */
const OPENING_MS = 2 * 60_000;
/** The scheme's own bounds on how long the payer's one-sided close may take. */
const MAX_WITHDRAW_DELAY_SECS = 2_592_000;

const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const memoIx = (text: string) => new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [], data: Buffer.from(text) });
const randomSalt = () => new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigUint64(0, true);

/** The bytes a payer signs to authorize one request of at most `authorizedAmount` on a server-voucher channel. */
export function batchAuthorizationPayload(a: { channelId: string; payer: string; operator: string; requestId: string; authorizedAmount: bigint; expiresAt: number }): Uint8Array {
  const id = new TextEncoder().encode(a.requestId);
  if (id.length < 1 || id.length > 256) throw new RangeError("requestId must be 1 to 256 bytes");
  const parts = [AUTHORIZATION_DOMAIN, decodeBase58(a.channelId), decodeBase58(a.payer), decodeBase58(a.operator)];
  const head = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(head + 2 + id.length + 16);
  let at = 0;
  for (const p of parts) out.set(p, at), (at += p.length);
  const v = new DataView(out.buffer);
  v.setUint16(at, id.length, true);
  out.set(id, at + 2);
  v.setBigUint64(at + 2 + id.length, a.authorizedAmount, true);
  v.setBigInt64(at + 10 + id.length, BigInt(a.expiresAt), true);
  return out;
}

/** The offer's hints, checked: what a channel transaction cannot be built without. */
function channelTerms(offer: X402Offer) {
  const x = offer.extra as { feePayer?: string; receiverAuthorizer?: string; withdrawDelay?: number; recentBlockhash?: string; recentSlot?: number };
  if (!x.feePayer || !x.receiverAuthorizer || !x.recentBlockhash || !Number.isSafeInteger(x.recentSlot) || !Number.isSafeInteger(x.withdrawDelay)) throw new Error("the offer does not carry what a channel needs: feePayer, receiverAuthorizer, withdrawDelay, recentBlockhash, recentSlot");
  if (x.withdrawDelay! <= 0 || x.withdrawDelay! > MAX_WITHDRAW_DELAY_SECS) throw new Error(`the offer's withdrawDelay of ${x.withdrawDelay} seconds is out of range`);
  return { feePayer: x.feePayer, receiverAuthorizer: x.receiverAuthorizer, withdrawDelay: x.withdrawDelay!, recentBlockhash: x.recentBlockhash, recentSlot: x.recentSlot! };
}

/** A version 0 transaction the gateway sponsors, signed by the payer only. */
function sponsored(ixs: TransactionInstruction[], units: number, feePayer: string, blockhash: string, payer: Keypair): string {
  const message = new TransactionMessage({
    payerKey: new PublicKey(feePayer),
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ...ixs],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([payer]);
  return Buffer.from(tx.serialize()).toString("base64");
}

/** The channel both schemes open: CUSP's fee payer as payee and rent payer, everything claimed goes to `payTo`. */
function openChannel(offer: X402Offer, payer: Keypair, p: { authorizedSigner: string; deposit: bigint; salt: bigint; memos: string[] }) {
  const t = channelTerms(offer);
  const feePayer = new PublicKey(t.feePayer);
  const { ix, channel } = openIx({
    payer: payer.publicKey,
    rentPayer: feePayer,
    payee: feePayer,
    mint: new PublicKey(offer.asset),
    authorizedSigner: new PublicKey(p.authorizedSigner),
    salt: p.salt,
    openSlot: BigInt(t.recentSlot),
    deposit: p.deposit,
    gracePeriod: t.withdrawDelay,
    splits: [{ recipient: new PublicKey(offer.payTo), bps: 10_000 }],
  });
  return { channel: channel.toBase58(), openSlot: t.recentSlot, transaction: sponsored([ix, ...p.memos.map(memoIx)], 200_000, t.feePayer, t.recentBlockhash, payer) };
}

/** The signed `upto` payment for an offer, as the PAYMENT-SIGNATURE header value. No RPC needed. */
export function buildUptoPayment(offer: X402Offer, payer: Keypair, opts: { nowSecs?: number } = {}): string {
  if (offer.scheme !== "upto") throw new Error(`the offer is ${offer.scheme}, not upto`);
  const { receiverAuthorizer } = channelTerms(offer);
  const salt = randomSalt();
  const memo = typeof offer.extra.memo === "string" ? offer.extra.memo : randomNonceHex();
  const c = openChannel(offer, payer, { authorizedSigner: receiverAuthorizer, deposit: BigInt(offer.amount), salt, memos: [memo] });
  return encodeB64Json({
    x402Version: 2,
    accepted: offer,
    payload: {
      from: payer.publicKey.toBase58(),
      maxAmount: offer.amount,
      expiresAt: (opts.nowSecs ?? Math.floor(Date.now() / 1000)) + offer.maxTimeoutSeconds,
      validAfter: 0,
      nonce: salt.toString(),
      openSlot: c.openSlot.toString(),
      channelId: c.channel,
      deposit: offer.amount,
      authorizedSigner: receiverAuthorizer,
      openTransaction: c.transaction,
    },
  });
}

export interface X402SessionState {
  payer: string;
  channel: string;
  /** `opening`: the deposit was sent and nobody said it landed. `halted`: a charge did not check out; only `refund` works. */
  status: "opening" | "open" | "halted" | "closed";
  /** The offer the channel was opened under. */
  terms: X402Offer;
  operator: string;
  salt: string;
  openSlot: number;
  depositMicro: string;
  /** A signed top-up nobody confirmed yet, and when it was signed: it may still land, so it counts against the cap. */
  toppingUp: { micro: string; at: number } | null;
  /** Total charged on this channel, by the last voucher that checked out. */
  chargedMicro: string;
  /** Requests whose answer never came: the most each may have been charged. */
  unseenMicro: string;
  requests: number;
  /** CUSP's last voucher, base58: the proof of `chargedMicro`. */
  voucher: string | null;
  openedAt: number;
  reason: string | null;
}

export interface X402SessionStore {
  load(payer: string): Promise<X402SessionState | null> | X402SessionState | null;
  save(state: X402SessionState): Promise<void> | void;
}

export class MemoryX402SessionStore implements X402SessionStore {
  private m = new Map<string, X402SessionState>();
  load(payer: string) {
    const s = this.m.get(payer);
    return s ? structuredClone(s) : null;
  }
  save(s: X402SessionState) {
    this.m.set(s.payer, structuredClone(s));
  }
}

export interface X402SessionOptions {
  /** The paying wallet. It signs deposits and requests, and needs no SOL: CUSP pays the fees and the channel's rent. */
  payer: Keypair;
  /** Micro-USDC to deposit when the channel opens, and again at each top-up. */
  depositMicro: bigint;
  /** The most this session may ever deposit (default `depositMicro`: no top-ups). This is the spend cap. */
  maxEscrowMicro?: bigint;
  /** The most one request may cost (default: what is left of the deposit). */
  maxPerRequestMicro?: bigint;
  baseUrl?: string;
  /** Mints to pay in, in order of preference (default CUSP USDC, then Circle USDC). */
  assets?: string[];
  /** Keys that may sign the vouchers. Default: whichever the gateway names when the channel opens, and only that one after. */
  operators?: string[];
  store?: X402SessionStore;
  fetch?: typeof fetch;
}

export interface X402SessionResult {
  completion: ChatCompletion;
  cusp: CuspMeta | null;
  /** The receipt, the countersignature, and CUSP's voucher against what was billed. */
  check: CheckResult;
  chargedMicro: string;
  /** Totals for the channel after this request. */
  spentMicro: string;
  depositMicro: string;
  channel: string;
  asset: string;
  /** The deposit's or top-up's transaction when this request made one; null when it was paid with a signature alone. */
  transaction: string | null;
}

interface BatchResponse extends PaymentResponse {
  extra?: { chargedAmount?: string; channelState?: { balance?: string; totalClaimed?: string }; voucher?: { channelId: string; maxClaimableAmount: string; expiresAt: number; signature: string } };
}

export class X402SessionError extends Error {
  constructor(
    message: string,
    readonly check?: CheckResult,
  ) {
    super(message);
    this.name = "X402SessionError";
  }
}

const isServerBatch = (a: X402Offer) => a.scheme === "batch-settlement" && a.extra.voucherSigner === "server" && typeof a.extra.operator === "string";

export class X402Session {
  readonly baseUrl: string;
  readonly payer: string;
  private readonly store: X402SessionStore;
  private readonly doFetch: typeof fetch;
  private readonly maxEscrow: bigint;
  private state: X402SessionState | null | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: X402SessionOptions) {
    if (opts.depositMicro <= 0n) throw new Error("depositMicro must be above 0");
    this.maxEscrow = opts.maxEscrowMicro ?? opts.depositMicro;
    if (this.maxEscrow < opts.depositMicro) throw new Error("maxEscrowMicro is below depositMicro");
    this.payer = opts.payer.publicKey.toBase58();
    this.store = opts.store ?? new MemoryX402SessionStore();
    this.baseUrl = (opts.baseUrl ?? CUSP_API_URL).replace(/\/+$/, "").replace(/\/v1$/, "");
    this.doFetch = opts.fetch ?? fetch;
  }

  /** The channel as the session knows it; null before the first request. */
  async current(): Promise<X402SessionState | null> {
    const s = await this.load();
    return s ? structuredClone(s) : null;
  }

  /** One chat, paid from the channel; the first one opens it. Calls run one after another: each checks the voucher before it. */
  chat(request: ChatRequest): Promise<X402SessionResult> {
    return this.one(() => this.pay({ ...request, stream: false }));
  }

  /** Close the channel. CUSP keeps what it charged and the rest of the deposit goes back to the wallet in the same transaction. */
  refund(): Promise<{ refundedMicro: string; chargedMicro: string; transaction: string | null }> {
    return this.one(() => this.close());
  }

  private one<T>(run: () => Promise<T>): Promise<T> {
    const r = this.queue.then(run);
    this.queue = r.catch(() => undefined);
    return r;
  }

  private async load(): Promise<X402SessionState | null> {
    if (this.state === undefined) this.state = await this.store.load(this.payer);
    return this.state ?? null;
  }

  private async save(s: X402SessionState): Promise<void> {
    this.state = s;
    await this.store.save(s);
  }

  // ---------------------------------------------------------------- one request

  private async pay(body: ChatRequest): Promise<X402SessionResult> {
    let s = await this.load();
    if (s?.status === "halted") throw new X402SessionError(`session halted: ${s.reason}; refund() returns what is left`);
    if (s?.status === "closed") s = null;
    let offer: X402Offer | null = null;
    let short = false;
    for (let tries = 0; ; tries++) {
      // A known channel first tries with the most this request may cost; CUSP holds and charges no more than its own
      // ceiling, so this saves asking for the price each time. A 402 brings the price, and the request is paid once more.
      let sent: { payload: Record<string, unknown>; accepted: X402Offer; authorized: bigint };
      if (s && !offer) {
        const left = BigInt(s.depositMicro) - BigInt(s.chargedMicro) - BigInt(s.unseenMicro);
        const authorized = this.opts.maxPerRequestMicro !== undefined && this.opts.maxPerRequestMicro < left ? this.opts.maxPerRequestMicro : left;
        if (authorized <= 0n) {
          offer = this.offerFor(await this.quote(body), s);
          continue;
        }
        sent = this.authorize(s, authorized);
      } else {
        offer ??= this.offerFor(await this.quote(body), null);
        const price = BigInt(offer.amount);
        if (this.opts.maxPerRequestMicro !== undefined && price > this.opts.maxPerRequestMicro) throw new X402SpendError(`the request may cost ${price} micro-USDC, above the cap of ${this.opts.maxPerRequestMicro}; lower max_tokens or raise the cap`);
        if (!s) {
          if (price > this.opts.depositMicro) throw new X402SpendError(`the request may cost ${price} micro-USDC, more than the ${this.opts.depositMicro} deposit; lower max_tokens or raise it`);
          ({ state: s, ...sent } = this.open(offer, price));
        } else {
          const deposit = BigInt(s.depositMicro);
          // Requests with no answer may have cost less than they were authorized for: CUSP knows, so its word decides.
          const need = BigInt(s.chargedMicro) + price - deposit;
          if (need <= 0n && !short) sent = this.authorize(s, price);
          else {
            if (s.toppingUp && Date.now() - s.toppingUp.at < OPENING_MS) throw new X402SessionError("the last top-up is not confirmed yet; try again in two minutes");
            const room = this.maxEscrow - deposit;
            const add = this.opts.depositMicro < room ? this.opts.depositMicro : room;
            if (add <= 0n || add < need) throw new X402SpendError(`the session has deposited ${deposit} of its ${this.maxEscrow} micro-USDC cap and spent ${s.chargedMicro}; this request may cost ${price}`);
            sent = this.topUp(s, offer, price, add);
          }
        }
      }
      const before = BigInt(s.unseenMicro);
      // Until the answer is checked, this request may have cost all it was authorized for.
      s.unseenMicro = (before + sent.authorized).toString();
      await this.save(s);
      const res = await this.post(body, encodeB64Json({ x402Version: 2, accepted: sent.accepted, payload: { channelConfig: this.config(s), ...sent.payload } }));
      if (res.status !== 402) return this.settle(s, before, sent.authorized, res, body);

      // Refused: nothing was charged.
      const pr = await readRequired(res);
      const why = pr.error ?? "payment refused";
      s.unseenMicro = before.toString();
      const gone = /_channel_state|_channel_closing/.test(why);
      const deposited = sent.payload.type === "deposit";
      if (gone && s.status === "opening" && !deposited && Date.now() - s.openedAt > OPENING_MS) {
        // The deposit never landed and no longer can.
        s = null;
        this.state = null;
        offer = this.offerFor(pr, null);
        if (tries < 2) continue;
      }
      if (s) {
        // A refused top-up may still have landed; the next answer's channel state says.
        await this.save(s);
        if (gone && s.status === "open") throw new X402SessionError(`the channel no longer takes requests (${why}); refund() returns what is left`);
      }
      const first = !short;
      short ||= /_cumulative_exceeds_deposit/.test(why);
      if (deposited || gone || (tries >= 1 && !(short && first))) throw new X402SessionError(`payment refused: ${why}${s?.status === "opening" ? "; if the deposit did not land, a new channel can be opened in two minutes" : ""}`);
      offer = this.offerFor(pr, s);
    }
  }

  /** Read the answer: move the total forward by exactly what CUSP proved and billed, or halt. */
  private async settle(s: X402SessionState, before: bigint, authorized: bigint, res: Response, body: ChatRequest): Promise<X402SessionResult> {
    const text = await res.text();
    const header = res.headers.get("payment-response");
    const pay = header ? decodeB64Json<BatchResponse>(header) : null;
    // No word on the payment (a proxy's error, say): the request stays counted as unseen.
    if (!pay) throw new X402SessionError(`the gateway answered ${res.status} with no PAYMENT-RESPONSE: ${text.slice(0, 300)}`);
    if (s.status === "opening") s.status = "open";
    const balance = pay.extra?.channelState?.balance;
    s.toppingUp = null;
    if (balance && /^\d+$/.test(balance) && BigInt(balance) > BigInt(s.depositMicro)) s.depositMicro = balance;
    if (!pay.success) {
      s.unseenMicro = before.toString();
      await this.save(s);
      throw new X402SessionError(`the request was not served and cost nothing (${res.status}): ${text.slice(0, 300)}`);
    }

    const v = pay.extra?.voucher;
    const charged = BigInt(s.chargedMicro);
    const total = v && /^\d+$/.test(v.maxClaimableAmount) ? BigInt(v.maxClaimableAmount) : null;
    const amount = total === null ? null : total - charged;
    let completion: ChatCompletion | null = null;
    try {
      completion = JSON.parse(text) as ChatCompletion;
    } catch {
      completion = null;
    }
    const answer = checkCompletion(completion, { request: body });
    const billed = answer.cusp?.countersignature?.billedMicro ?? null;
    const paid: CheckResult["checks"] = [
      { name: "voucher", ok: !!v && total !== null && v.channelId === s.channel && v.expiresAt === 0 && verifyDetached(s.operator, voucherPayload(s.channel, total), signatureHex(v.signature)) },
      { name: "charge within the authorization", ok: amount !== null && amount >= 0n && amount <= authorized + before, detail: `${amount} of ${authorized + before}` },
      { name: "charge matches the receipt", ok: amount !== null && billed !== null && (before === 0n ? amount === BigInt(billed) : amount >= BigInt(billed)), detail: `${amount} against ${billed} billed` },
      { name: "charge as stated", ok: billed !== null && pay.extra?.chargedAmount === billed, detail: String(pay.extra?.chargedAmount) },
    ];
    const failed = paid.filter((c) => !c.ok);
    if (failed.length) {
      s.status = "halted";
      s.reason = `request ${answer.cusp?.requestId ?? "?"} failed: ${failed.map((c) => c.name).join(", ")}`;
      await this.save(s);
      throw new X402SessionError(`session halted: ${s.reason}`, { ok: false, checks: [...answer.checks, ...paid] });
    }
    // The voucher is for everything so far, so whatever earlier answers never arrived is accounted for too.
    s.chargedMicro = total!.toString();
    s.unseenMicro = "0";
    s.voucher = v!.signature;
    s.requests++;
    await this.save(s);
    return {
      completion: completion!,
      cusp: answer.cusp,
      check: { ok: answer.ok, checks: [...answer.checks, ...paid] },
      chargedMicro: billed!,
      spentMicro: s.chargedMicro,
      depositMicro: s.depositMicro,
      channel: s.channel,
      asset: s.terms.asset,
      transaction: pay.transaction || null,
    };
  }

  private async close(): Promise<{ refundedMicro: string; chargedMicro: string; transaction: string | null }> {
    const s = await this.load();
    if (!s || s.status === "closed") throw new X402SessionError("there is no open session");
    const { payload } = this.authorize(s, 0n);
    const header = encodeB64Json({ x402Version: 2, accepted: s.terms, payload: { ...payload, type: "refund", channelConfig: this.config(s) } });
    const res = await this.doFetch(`${this.baseUrl}/v1/chat/completions`, { headers: { "payment-signature": header } });
    if (!res.ok) {
      const why = res.status === 402 ? (await readRequired(res)).error : (await res.text()).slice(0, 300);
      throw new X402SessionError(`the channel was not closed (${res.status}): ${why}`);
    }
    const header2 = res.headers.get("payment-response");
    const pay = header2 ? decodeB64Json<BatchResponse>(header2) : null;
    if (!pay?.success) throw new X402SessionError("the gateway did not confirm the refund");
    const claimed = BigInt(pay.extra?.channelState?.totalClaimed ?? s.chargedMicro);
    const most = BigInt(s.chargedMicro) + BigInt(s.unseenMicro);
    s.status = "closed";
    s.reason = claimed > most ? `closed at ${claimed}, above the ${most} this session agreed to` : null;
    s.chargedMicro = claimed.toString();
    s.unseenMicro = "0";
    await this.save(s);
    if (s.reason) throw new X402SessionError(s.reason);
    return { refundedMicro: pay.amount, chargedMicro: s.chargedMicro, transaction: pay.transaction || null };
  }

  // ---------------------------------------------------------------- what gets signed

  private config(s: X402SessionState) {
    const x = s.terms.extra as { receiverAuthorizer: string; withdrawDelay: number };
    return { payer: s.payer, payerAuthorizer: s.operator, receiver: s.terms.payTo, receiverAuthorizer: x.receiverAuthorizer, token: s.terms.asset, withdrawDelay: x.withdrawDelay, salt: s.salt, openSlot: s.openSlot, voucherSigner: "server" as const };
  }

  private authorize(s: Pick<X402SessionState, "channel" | "payer" | "operator" | "terms">, amount: bigint) {
    const f = { channelId: s.channel, payer: s.payer, operator: s.operator, requestId: randomNonceHex(), authorizedAmount: amount, expiresAt: Math.floor(Date.now() / 1000) + AUTHORIZATION_SECS };
    const signature = encodeBase58(fromHex(signDetached({ seed: this.opts.payer.secretKey.slice(0, 32) }, batchAuthorizationPayload(f))));
    const authorization = { type: "proof", channelId: f.channelId, payer: f.payer, requestId: f.requestId, authorizedAmount: amount.toString(), expiresAt: f.expiresAt, signature };
    return { payload: { type: "authorization", authorization } as Record<string, unknown>, accepted: { ...s.terms, amount: amount.toString() }, authorized: amount };
  }

  private open(offer: X402Offer, price: bigint) {
    const salt = randomSalt();
    const operator = offer.extra.operator as string;
    const c = openChannel(offer, this.opts.payer, {
      authorizedSigner: operator,
      deposit: this.opts.depositMicro,
      salt,
      memos: [`x402:batch-settlement:svm:rcvauth:v1:${String(offer.extra.receiverAuthorizer)}`, typeof offer.extra.memo === "string" ? offer.extra.memo : randomNonceHex()],
    });
    const state: X402SessionState = { payer: this.payer, channel: c.channel, status: "opening", terms: offer, operator, salt: salt.toString(), openSlot: c.openSlot, depositMicro: this.opts.depositMicro.toString(), chargedMicro: "0", unseenMicro: "0", toppingUp: null, requests: 0, voucher: null, openedAt: Date.now(), reason: null };
    const a = this.authorize(state, price);
    return { ...a, state, payload: { ...a.payload, type: "deposit", deposit: { amount: state.depositMicro, transaction: c.transaction } } };
  }

  private topUp(s: X402SessionState, offer: X402Offer, price: bigint, add: bigint) {
    const t = channelTerms(offer);
    const ix = topUpIx(new PublicKey(s.channel), this.opts.payer.publicKey, new PublicKey(s.terms.asset), add);
    const transaction = sponsored([ix, memoIx(typeof offer.extra.memo === "string" ? offer.extra.memo : randomNonceHex())], 60_000, t.feePayer, t.recentBlockhash, this.opts.payer);
    s.toppingUp = { micro: add.toString(), at: Date.now() };
    const a = this.authorize(s, price);
    return { ...a, payload: { ...a.payload, type: "deposit", deposit: { amount: add.toString(), transaction } } };
  }

  // ---------------------------------------------------------------- the gateway

  /** The price of a request, with every offer; nothing is paid. */
  async quote(request: ChatRequest): Promise<PaymentRequired> {
    const res = await this.post({ ...request, stream: false }, null);
    if (res.status !== 402) throw new Error(`expected a 402 with a price, got ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return readRequired(res);
  }

  /** The session offer to use: a new channel's by mint preference, or the one that matches the open channel. */
  private offerFor(pr: PaymentRequired, s: X402SessionState | null): X402Offer {
    const offers = pr.accepts.filter(isServerBatch);
    if (s) {
      const same = offers.find((a) => a.asset === s.terms.asset && a.payTo === s.terms.payTo && a.network === s.terms.network && a.extra.operator === s.operator && a.extra.feePayer === s.terms.extra.feePayer);
      if (!same) throw new X402SessionError("the gateway no longer offers this channel's terms; refund() returns what is left");
      return same;
    }
    const assets = this.opts.assets ?? DEFAULT_ASSETS;
    const offer = assets.map((asset) => offers.find((a) => a.asset === asset)).find(Boolean);
    if (!offer) throw new Error(`no metered session is offered for ${assets.join(" or ")}; offered: ${pr.accepts.map((a) => `${a.scheme}/${a.asset}`).join(", ")}`);
    if (this.opts.operators && !this.opts.operators.includes(offer.extra.operator as string)) throw new X402SessionError(`the gateway's voucher key ${String(offer.extra.operator)} is not one of yours`);
    return offer;
  }

  private post(body: ChatRequest, payment: string | null): Promise<Response> {
    return this.doFetch(`${this.baseUrl}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...(payment ? { "payment-signature": payment } : {}) }, body: JSON.stringify(body) });
  }
}

async function readRequired(res: Response): Promise<PaymentRequired> {
  const header = res.headers.get("payment-required");
  return parsePaymentRequired(header ?? (await res.json()));
}

function signatureHex(b58: string): string {
  try {
    return toHex(decodeBase58(b58));
  } catch {
    return "";
  }
}
