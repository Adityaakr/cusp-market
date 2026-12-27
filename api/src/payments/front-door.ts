/**
 * The 402 front door for the Worker: any agent can pay per call with no CUSP account. A request that carries neither
 * an account nor a payment credential gets `402 Payment Required` with every way to pay:
 *
 *   - MPP `session` (`WWW-Authenticate: Payment … intent="session"`), operator-signed: the client opens a Foundation
 *     payment channel to the lifecycle key (splits 100% to the vault, the hub's leg-1 grace), CUSP co-signs as fee
 *     payer, and every later call is a `use` with the payer's bearer proof. The channel lives in a ChannelSession like
 *     any operator channel (`chan:<channel>`), and the settlement loop claims it and answers its close.
 *   - x402 v2 (`PAYMENT-REQUIRED`), up to four offers per mint (`X402Offer`):
 *       `batch-settlement`         a channel the client signs vouchers on; each request costs its ceiling;
 *       `exact`                    one TransferChecked of the ceiling to the vault, billed through a fixed-price hold;
 *       `upto`                     a one-request channel, closed with the actual cost before the answer goes back;
 *       `batch-settlement:server`  a channel CUSP's operator key signs vouchers on, for the actual cost of each request
 *                                  the payer authorized.
 *
 * Ported from `gateway/src/spot/front-door.ts` (node, web3.js, in-memory sessions) to Workers: fetch RPC, the
 * engine's Durable Object ledgers for all state, and request-scoped work only (claims happen in `PaymentsOps`).
 * The caller computes each request's ceiling and supplies `serve`, which routes the call and returns its signed
 * receipt and actual cost; the front door only takes the money and keeps the books.
 */
import type { SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { encodeBase58 } from "@cusp/sdk/base58";

import { admitChannel, leg1Splits } from "./admission";
import { decodeChannel, PAYMENT_CHANNELS_PROGRAM, type SplitEntry } from "./channels";
import type { CuspPaymentEngine } from "./engine";
import { makeChallenge, MppError, parseCredential, PAYMENT_RECEIPT_HEADER, PROBLEM_BASE, receipt, verifyOpen, verifyProof, wwwAuthenticate, type Credential, type SessionTerms } from "./mpp";
import { Settler, type VoucherSource } from "./settler";
import { cosignTransaction, isAddress, RpcError, type SolanaRpc, type TxSigner } from "./solana";
import { MemoryStorage } from "./storage";
import { PaymentError, type AccountRef, type Capture, type ChannelVoucher, type Hold, type HoldCode } from "./types";
import { checkChannelVoucher } from "./voucher";
import {
  batchRequirements,
  batchResponse,
  batchVoucher,
  checkBatchConfig,
  encodeHeader,
  exactRequirements,
  parsePaymentHeader,
  paymentRequired,
  settlementResponse,
  verifyBatchDeposit,
  verifyBatchOpen,
  verifyBatchTopUp,
  verifyExact,
  X402_PAYMENT_REQUIRED,
  X402_PAYMENT_RESPONSE,
  X402_PAYMENT_SIGNATURE,
  X402Error,
  type BatchChannelConfig,
  type BatchTerms,
  type ExactTerms,
  type PaymentPayload,
} from "./x402";
import { authorizationNonceTtl, uptoRequirements, verifyAuthorization, verifyUpto, wireVoucher, type UptoTerms } from "./x402-metered";

/** One x402 offer in the 402: a scheme, and for batch-settlement who signs the vouchers (the client by default). */
export type X402Offer = "exact" | "batch-settlement" | "batch-settlement:server" | "upto";
/** Every offer, in the order they go into the 402: a client that takes the first offer it knows keeps the ones it had. */
export const X402_OFFERS: readonly X402Offer[] = ["batch-settlement", "exact", "upto", "batch-settlement:server"];

/**
 * The x402 offers the gateway makes: all of them, or the ones `X402_OFFERS` names (comma-separated). `upto` costs CUSP
 * two transactions for each request, so it can be switched off without a code change.
 */
export function x402Offers(env: { X402_OFFERS?: string }): X402Offer[] {
  const named = (env.X402_OFFERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return named.length ? X402_OFFERS.filter((o) => named.includes(o)) : [...X402_OFFERS];
}

export interface FrontDoorConfig {
  engine: CuspPaymentEngine;
  rpc: SolanaRpc;
  /** Leg-1 payee, fee payer and rent payer of MPP channels, and the x402 sponsor. */
  lifecycle: TxSigner;
  /** The operator key's public key: MPP channels' voucher signer. */
  operator: string;
  vault: string;
  /** The primary payment mint, offered first. */
  mint: string;
  /** More accepted mints (1:1 USD stablecoins with the same decimals, e.g. Circle's devnet USDC): offered too. */
  extraMints?: string[];
  decimals?: number;
  mppNetwork: "mainnet" | "devnet" | "localnet";
  x402Network: string;
  pricePerTokenMicro: bigint;
  suggestedDepositMicro: bigint;
  minimumDepositMicro: bigint;
  /** The operator-mode deposit cap (CUSP's key can sign all of it). */
  maxDepositMicro: bigint;
  graceSecs?: number;
  challengeSecret: Uint8Array;
  realm: string;
  treasuryOwner: string;
  /** Whether a voucher's signer is a registered agent's key: such a channel is spent only under its owner's rules (session mode). */
  isAgentKey?: (signer: string) => Promise<boolean>;
  programId?: string;
  /** The x402 offers made (default `batch-settlement` with client vouchers, and `exact`). */
  x402Schemes?: X402Offer[];
  /** The batch-settlement deposit target CUSP suggests (default 1 USDC). */
  batchMinDepositMicro?: bigint;
  /** The settlement loop: claims MPP channels and answers their close. */
  ops?: { trackChannel(channel: string, session: string, splits: SplitEntry[], opts?: { oneRequest?: boolean }): Promise<void> };
  now?: () => number;
}

export interface Served {
  status: number;
  json: unknown;
  /** What the call cost (micro-USDC), at most the ceiling. */
  actualMicro: bigint;
  /** The provider's signed receipt; without one nothing is billed. */
  receipt: SignedReceiptV1 | null;
  headers?: Record<string, string>;
}

export type Serve = (ctx: { account: AccountRef; requestId: string; ceilingMicro: bigint }) => Promise<Served>;

const problem = (kind: string, detail: string) => ({ type: `${PROBLEM_BASE}${kind}`, title: kind, status: 402, detail });
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** For the log: an RPC URL can carry an API key. */
const logged = (e: unknown) => String(e).replace(/https?:\/\/\S+/g, "<url>");
/** Why a transaction failed, for the payer: what the chain said, never an internal error's text. */
const chainReason = (e: unknown) => {
  if (e instanceof RpcError) return e.message;
  console.error("front door", logged(e));
  return "the transaction could not be sent or confirmed";
};

export function isFrontDoorRequest(h: Headers): boolean {
  return h.has(X402_PAYMENT_SIGNATURE) || (h.get("authorization") ?? "").startsWith("Payment ");
}

/** The channel a payment is about, for a 402 that tells its client where it stands (batch-settlement section 4.6). */
interface ChannelNote {
  asset: string;
  server: boolean;
  extra: Record<string, unknown>;
}
type Refuse = (code: string, detail: string, note?: ChannelNote) => Promise<Response>;
/** The reference client compares this code with the whole `error`, so it is sent bare. */
const CUMULATIVE_MISMATCH = "invalid_batch_settlement_svm_cumulative_amount_mismatch";

type ChainNow = [Awaited<ReturnType<SolanaRpc["getLatestBlockhash"]>>, number];
const CHAIN_NOW_TTL_MS = 10_000;
const chainNowCache = new Map<unknown, { at: number; value: Promise<ChainNow> }>();

/**
 * The latest blockhash and slot for a 402, shared for 10 s per RPC endpoint (and while a lookup is in flight), so an
 * unauthenticated request costs no RPC call of its own. A 10 s old blockhash still leaves a payer most of its ~60 s.
 */
function chainNow(rpc: SolanaRpc): Promise<ChainNow> {
  const key = (rpc as { url?: string }).url ?? rpc;
  const hit = chainNowCache.get(key);
  if (hit && Date.now() - hit.at < CHAIN_NOW_TTL_MS) return hit.value;
  const value = Promise.all([rpc.getLatestBlockhash(), rpc.getSlot()]);
  chainNowCache.set(key, { at: Date.now(), value });
  value.catch(() => chainNowCache.delete(key));
  return value;
}

export class FrontDoor {
  private readonly cfg: FrontDoorConfig;
  private readonly now: () => number;
  private readonly splits: SplitEntry[];

  constructor(cfg: FrontDoorConfig) {
    this.cfg = cfg;
    this.now = cfg.now ?? Date.now;
    this.splits = leg1Splits(cfg.vault);
  }

  private grace(): number {
    return this.cfg.graceSecs ?? 3600;
  }

  /** Every accepted mint, the primary first. */
  mints(): string[] {
    return [...new Set([this.cfg.mint, ...(this.cfg.extraMints ?? [])])];
  }

  sessionTerms(mint = this.cfg.mint): SessionTerms {
    return {
      realm: this.cfg.realm,
      network: this.cfg.mppNetwork,
      currency: mint,
      decimals: this.cfg.decimals ?? 6,
      payee: this.cfg.lifecycle.publicKey,
      operator: this.cfg.operator,
      pricePerToken: this.cfg.pricePerTokenMicro,
      suggestedDeposit: this.cfg.suggestedDepositMicro,
      minimumDeposit: this.cfg.minimumDepositMicro,
      gracePeriodSeconds: this.grace(),
      splits: this.splits,
      idleTimeoutSeconds: 3600,
      challengeTtlMs: 300_000,
      programId: this.cfg.programId,
    };
  }

  private offers(): X402Offer[] {
    return this.cfg.x402Schemes ?? ["batch-settlement", "exact"];
  }

  /** The offers a request of this size can take: CUSP's key may not sign for a deposit above its cap. */
  private offersFor(ceilingMicro: bigint): X402Offer[] {
    const metered = ceilingMicro > 0n && ceilingMicro <= this.cfg.maxDepositMicro;
    return this.offers().filter((o) => metered || (o !== "upto" && o !== "batch-settlement:server"));
  }

  batchTerms(mint = this.cfg.mint): BatchTerms {
    return {
      network: this.cfg.x402Network,
      asset: mint,
      decimals: this.cfg.decimals ?? 6,
      payTo: this.cfg.vault,
      feePayer: this.cfg.lifecycle.publicKey,
      receiverAuthorizer: this.cfg.operator,
      withdrawDelay: this.grace(),
      minDeposit: this.cfg.batchMinDepositMicro ?? 1_000_000n,
      maxTimeoutSeconds: 300,
      programId: this.cfg.programId,
    };
  }

  /** Batch-settlement with CUSP's operator key as the voucher signer: each request is charged what it cost. */
  serverBatchTerms(mint = this.cfg.mint): BatchTerms & { operator: string } {
    const t = this.batchTerms(mint);
    const min = t.minDeposit < this.cfg.maxDepositMicro ? t.minDeposit : this.cfg.maxDepositMicro;
    return { ...t, minDeposit: min, operator: this.cfg.operator };
  }

  uptoTerms(mint = this.cfg.mint): UptoTerms {
    const { minDeposit: _, ...t } = this.batchTerms(mint);
    return t;
  }

  exactTerms(mint = this.cfg.mint): ExactTerms {
    return { network: this.cfg.x402Network, asset: mint, decimals: this.cfg.decimals ?? 6, payTo: this.cfg.vault, feePayer: this.cfg.lifecycle.publicKey, maxTimeoutSeconds: 60 };
  }

  /** The 402 with every offer for a request whose worst case is `ceilingMicro`. */
  async challenge(url: string, ceilingMicro: bigint, why?: { problem?: ReturnType<typeof problem>; x402Error?: string; note?: ChannelNote }): Promise<Response> {
    const [bh, slot] = await chainNow(this.cfg.rpc);
    // One MPP challenge and one x402 offer per scheme for each accepted mint, the primary mint first.
    const mints = this.mints();
    const mpp = mints.map((m) => makeChallenge(this.cfg.challengeSecret, this.sessionTerms(m), { blockhash: bh.blockhash, slot }, this.now()));
    const hints = { ...bh, slot };
    const batch = (t: BatchTerms) => {
      const a = batchRequirements(t, ceilingMicro, hints);
      const n = why?.note;
      return n && n.asset === t.asset && n.server === !!t.operator ? { ...a, extra: { ...a.extra, ...n.extra } } : a;
    };
    const accepts = mints.flatMap((m) =>
      this.offersFor(ceilingMicro).map((o) =>
        o === "exact" ? exactRequirements(this.exactTerms(m), ceilingMicro, bh) : o === "upto" ? uptoRequirements(this.uptoTerms(m), ceilingMicro, hints) : batch(o === "batch-settlement" ? this.batchTerms(m) : this.serverBatchTerms(m)),
      ),
    );
    const pr = paymentRequired(url, "CUSP inference", accepts, why?.x402Error);
    const headers = new Headers({ "content-type": "application/json", [X402_PAYMENT_REQUIRED]: encodeHeader(pr), "cache-control": "no-store" });
    for (const c of mpp) headers.append("www-authenticate", wwwAuthenticate(c));
    return new Response(JSON.stringify({ ...pr, ...(why?.problem ? { problem: why.problem } : {}) }), { status: 402, headers });
  }

  /** Take payment for one call and serve it. `ceilingMicro` is the most it can cost. */
  async handle(req: Request, ceilingMicro: bigint, serve: Serve): Promise<Response> {
    const sig = req.headers.get(X402_PAYMENT_SIGNATURE);
    const auth = req.headers.get("authorization") ?? "";
    if (sig) return this.x402(req.url, sig, ceilingMicro, serve);
    if (auth.startsWith("Payment ")) return this.mpp(req.url, auth, ceilingMicro, serve);
    return this.challenge(req.url, ceilingMicro);
  }

  /**
   * GET on a paid route. The x402 reference client closes a channel this way: an unpaid GET for the current terms, then a
   * GET with a `refund` payload. Nothing is served or charged here, so any other payment is refused.
   */
  async handleGet(req: Request): Promise<Response> {
    const sig = req.headers.get(X402_PAYMENT_SIGNATURE);
    if (!sig) return this.challenge(req.url, 1n, { x402Error: "this route is paid with POST; a GET lists the terms and closes a channel (payload type refund)" });
    return this.x402(req.url, sig, 1n, null);
  }

  // ---------------------------------------------------------------- shared

  private async sendCosigned(tx: Parameters<typeof cosignTransaction>[0]): Promise<string> {
    const wire = await cosignTransaction(tx, this.cfg.lifecycle);
    const signature = await this.cfg.rpc.sendTransaction(wire);
    await this.cfg.rpc.confirm(signature);
    return signature;
  }

  /** Bill one call: hold the ceiling, serve, capture what the receipt covers (or release). */
  private async serveOn(account: AccountRef, ceilingMicro: bigint, serve: Serve, flat = false): Promise<{ served: Served; hold: Hold; billed: bigint; capture: Capture | null } | { refused: string; code?: HoldCode; availableMicro: string }> {
    const requestId = crypto.randomUUID();
    const signer = account.session?.voucher?.signer;
    if (signer && (await this.cfg.isAgentKey?.(signer))) return { refused: "this key belongs to a registered agent, whose owner's rules apply: pay in session mode (x-cusp-channel, x-cusp-voucher, x-cusp-auth)", availableMicro: "0" };
    const h = await this.cfg.engine.hold(account, requestId, ceilingMicro, { flat });
    if (!h.ok) return { refused: h.reason ?? h.code ?? "refused", ...(h.code ? { code: h.code } : {}), availableMicro: h.availableMicro };
    let served: Served;
    try {
      served = await serve({ account, requestId, ceilingMicro });
    } catch (e) {
      console.error("front door serve", requestId, logged(e));
      await this.cfg.engine.release(h.hold);
      served = { status: 502, json: { error: { message: "the request could not be served", type: "upstream_error" } }, actualMicro: 0n, receipt: null };
      return { served, hold: h.hold, billed: 0n, capture: null };
    }
    if (served.status >= 400 || !served.receipt || served.actualMicro <= 0n) {
      await this.cfg.engine.release(h.hold);
      return { served, hold: h.hold, billed: 0n, capture: null };
    }
    const c = await this.cfg.engine.capture(h.hold, served.actualMicro, served.receipt);
    return { served, hold: h.hold, billed: BigInt(c.billedMicro), capture: c };
  }

  private settler(): Settler {
    return new Settler(new MemoryStorage(), { rpc: this.cfg.rpc, payee: this.cfg.lifecycle, feePayer: this.cfg.lifecycle, treasuryOwner: this.cfg.treasuryOwner, programId: this.cfg.programId });
  }

  /** Close a channel now: settle_and_seal with the operator's latest voucher, then distribute. */
  private async closeNow(channel: string): Promise<{ signature: string | null; settled: bigint }> {
    const s = this.settler();
    const session = `chan:${channel}`;
    await s.track(channel, session, this.splits);
    const source: VoucherSource = this.cfg.engine.voucherSource();
    const evs = await s.closeNow(channel, source);
    const err = evs.find((e) => e.kind === "error");
    if (err) throw new Error(String(err.detail.message ?? "close failed"));
    const sealed = evs.find((e) => e.kind === "sealed_with_voucher" || e.kind === "sealed_without_voucher");
    const acct = await this.cfg.rpc.getAccountInfo(channel);
    const settled = acct ? decodeChannel(acct.data).settled : BigInt(String(sealed?.detail.settled ?? 0));
    return { signature: sealed?.signature ?? null, settled };
  }

  // ---------------------------------------------------------------- MPP session

  private async mpp(url: string, authorization: string, ceilingMicro: bigint, serve: Serve): Promise<Response> {
    const refuse = (e: MppError) => this.challenge(url, ceilingMicro, { problem: problem(e.problem, e.message) });
    let cred: Credential;
    try {
      cred = parseCredential(authorization, this.cfg.challengeSecret, this.now());
    } catch (e) {
      if (e instanceof MppError) return refuse(e);
      throw e;
    }
    try {
      const action = cred.payload.action;
      if (action === "open") return await this.mppOpen(cred, ceilingMicro, serve);
      const channel = String(cred.payload.channelId ?? "");
      if (!isAddress(channel)) throw new MppError("malformed-credential", "channelId is not an address");
      const proof = verifyProof(cred.payload.authentication, channel);
      const account: AccountRef = { id: channel, session: { channel, voucher: null } };
      const view = await this.cfg.engine.view(account);
      if (!view.channel || view.channel.address !== channel) throw new MppError("verification-failed", "no open session for this channel");
      if (view.channel.payer !== proof.payer) throw new MppError("verification-failed", "the bearer proof is not the channel payer's");
      // A close that failed on chain leaves the session closing: it takes no more calls, and the close can be retried.
      if (view.channel.status !== "open" && !(action === "close" && view.channel.status === "closing")) throw new MppError("verification-failed", "the session is closed");
      if (action === "use") return await this.mppServe(account, cred, ceilingMicro, serve);
      if (action === "close") return await this.mppClose(account, cred);
      throw new MppError("verification-failed", `action ${String(action)} is not supported on an operator-signed session`);
    } catch (e) {
      if (e instanceof MppError) return refuse(e);
      if (e instanceof PaymentError) return refuse(new MppError("verification-failed", e.message));
      throw e;
    }
  }

  /** Stop the channel taking calls; false while some are still being served (see ChannelSessionCore.beginClose). */
  private async canClose(account: AccountRef): Promise<Response | null> {
    const c = await this.cfg.engine.beginClose(account);
    return c.ok ? null : json(409, { error: { message: `${c.inFlight} request(s) on this channel are still being served; close it when they have finished`, type: "invalid_request_error", code: "requests_in_flight" } }, { "retry-after": "5" });
  }

  private async mppOpen(cred: Credential, ceilingMicro: bigint, serve: Serve): Promise<Response> {
    const currency = String(cred.request.currency ?? "");
    if (!this.mints().includes(currency)) throw new MppError("invalid-challenge", `currency ${currency} is not accepted`);
    const terms = this.sessionTerms(currency);
    const v = verifyOpen(cred, terms, BigInt(await this.cfg.rpc.getSlot()));
    if (v.deposit > this.cfg.maxDepositMicro) throw new MppError("verification-failed", `deposit ${v.deposit} is above the ${this.cfg.maxDepositMicro} operator-mode cap`);
    const account: AccountRef = { id: v.channel, session: { channel: v.channel, voucher: null } };
    if (!(await this.cfg.engine.useNonce(account, "mpp-open", v.channel))) throw new MppError("verification-failed", "an open for this channel is already in flight");
    if (await this.cfg.rpc.getAccountInfo(v.channel)) throw new MppError("verification-failed", "this channel is already open (replayed open)");
    try {
      await this.sendCosigned(v.open.tx);
    } catch (e) {
      throw new MppError("verification-failed", `open failed on chain: ${chainReason(e)}`);
    }
    const acct = await this.cfg.rpc.getAccountInfo(v.channel);
    if (!acct) throw new MppError("verification-failed", "channel not found after open");
    const state = decodeChannel(acct.data);
    const adm = admitChannel(state, { owner: acct.owner, address: v.channel, splits: v.splits }, {
      payee: terms.payee,
      vault: this.cfg.vault,
      mint: terms.currency,
      minGraceSecs: this.grace(),
      expectedSigner: this.cfg.operator,
      minDeposit: this.cfg.minimumDepositMicro,
      maxDeposit: this.cfg.maxDepositMicro,
      programId: this.cfg.programId ?? PAYMENT_CHANNELS_PROGRAM,
    });
    const bound = state.payer === v.payer && state.rentPayer === terms.payee && state.deposit === v.deposit;
    if (!adm.ok || !bound) {
      await this.closeNow(v.channel).catch(() => undefined);
      throw new MppError("verification-failed", bound ? `admission refused: ${adm.detail.join("; ")}` : "the confirmed channel does not bind the challenge");
    }
    await this.cfg.engine.attachChannel(account, { address: v.channel, kind: "operator", signer: this.cfg.operator, depositMicro: state.deposit.toString(), settledMicro: "0", status: "open", payer: v.payer });
    await this.cfg.ops?.trackChannel(v.channel, `chan:${v.channel}`, v.splits);
    return this.mppServe(account, cred, ceilingMicro, serve);
  }

  private async mppServe(account: AccountRef, cred: Credential, ceilingMicro: bigint, serve: Serve): Promise<Response> {
    const r = await this.serveOn(account, ceilingMicro, serve);
    if ("refused" in r) throw new MppError("verification-failed", `the channel has ${r.availableMicro} left and this call can cost up to ${ceilingMicro}: ${r.refused}. Close it and open a new session`);
    const view = await this.cfg.engine.view(account);
    const spent = BigInt(view.channel?.spentMicro ?? "0");
    return json(r.served.status, r.served.json, {
      ...r.served.headers,
      [PAYMENT_RECEIPT_HEADER]: receipt({ channelId: account.session!.channel, challengeId: cred.challenge.id, acceptedCumulative: spent, spent, idleTimeoutSeconds: 3600 }, this.now()),
      "x-cusp-charged": r.billed.toString(),
      "x-cusp-channel": account.session!.channel,
    });
  }

  private async mppClose(account: AccountRef, cred: Credential): Promise<Response> {
    const channel = account.session!.channel;
    const busy = await this.canClose(account);
    if (busy) return busy;
    const view = await this.cfg.engine.view(account);
    const deposit = BigInt(view.channel?.depositMicro ?? "0");
    const spent = BigInt(view.channel?.spentMicro ?? "0");
    const closed = await this.closeNow(channel);
    return json(
      200,
      { closed: true, channel, settled: closed.settled.toString(), refunded: (deposit - closed.settled).toString(), signature: closed.signature },
      { [PAYMENT_RECEIPT_HEADER]: receipt({ channelId: channel, challengeId: cred.challenge.id, acceptedCumulative: spent, spent: closed.settled, idleTimeoutSeconds: 3600, ...(closed.signature ? { txHash: closed.signature } : {}), refunded: deposit - closed.settled }, this.now()) },
    );
  }

  // ---------------------------------------------------------------- x402

  /** The mint an x402 payment names: one CUSP accepts (its terms are checked against the payload from there). */
  private assetOf(p: PaymentPayload): string {
    const asset = String((p.accepted as { asset?: unknown }).asset ?? this.cfg.mint);
    if (!this.mints().includes(asset)) throw new X402Error("invalid_payload", `asset ${asset} is not accepted; accepted: ${this.mints().join(", ")}`);
    return asset;
  }

  /** `serve` is null on a GET, which can only close a channel. */
  private async x402(url: string, header: string, ceilingMicro: bigint, serve: Serve | null): Promise<Response> {
    // A refused payment gets a fresh 402 and no PAYMENT-RESPONSE: with one, the reference client would not read the
    // PAYMENT-REQUIRED next to it, which is where the corrective channel state is.
    const refuse: Refuse = (code, detail, note) =>
      this.challenge(url, ceilingMicro, { x402Error: code === CUMULATIVE_MISMATCH ? code : `${code}: ${detail}`, problem: problem("verification-failed", `${code}: ${detail}`), ...(note ? { note } : {}) });
    try {
      const p = parsePaymentHeader(header);
      const scheme = p.accepted.scheme;
      const server = scheme === "batch-settlement" && (p.accepted.extra?.voucherSigner === "server" || (p.payload.channelConfig as BatchChannelConfig | undefined)?.voucherSigner === "server");
      const offer = server ? "batch-settlement:server" : scheme;
      if (!this.offers().includes(offer as X402Offer)) throw new X402Error("unsupported_scheme", server ? "server voucher mode is not offered" : `scheme ${scheme} is not offered`);
      if (offer === "batch-settlement" || server) {
        const t = server ? this.serverBatchTerms(this.assetOf(p)) : this.batchTerms(this.assetOf(p));
        if (p.payload.type === "refund") return await this.batchRefund(p, t, ceilingMicro, refuse);
        if (serve) return await this.batch(p, t, ceilingMicro, serve, refuse);
      }
      if (!serve) return refuse("invalid_payload", "a GET takes only a batch-settlement refund; send the paid request with POST");
      if (scheme === "exact") return await this.exact(p, ceilingMicro, serve, refuse);
      return await this.upto(p, ceilingMicro, serve, refuse);
    } catch (e) {
      if (e instanceof X402Error) return refuse(e.code, e.message);
      throw e;
    }
  }

  // ---------------------------------------------------------------- x402 batch-settlement

  /** Where the channel stands, with the voucher that proves it, for a client whose own count is off. */
  private async noteOf(account: AccountRef, t: BatchTerms): Promise<ChannelNote | undefined> {
    const ch = (await this.cfg.engine.view(account)).channel;
    if (!ch) return undefined;
    const v = await this.cfg.engine.bestVoucher(account);
    return {
      asset: t.asset,
      server: !!t.operator,
      extra: {
        channelState: { channelId: ch.address, balance: ch.depositMicro, totalClaimed: ch.settledMicro, withdrawRequestedAt: 0, chargedCumulativeAmount: ch.spentMicro },
        // Only a voucher for exactly what was charged proves it.
        ...(v && v.cumulative === ch.spentMicro ? { voucherState: { signedMaxClaimable: v.cumulative, expiresAt: 0, signature: wireVoucher(v).signature } } : {}),
      },
    };
  }

  /** The channel of this config if CUSP serves it, with the ledger's view of it. */
  private async knownChannel(t: BatchTerms, cc: BatchChannelConfig, channel: string) {
    const account: AccountRef = { id: channel, session: { channel, voucher: null } };
    const ch = await this.cfg.engine.known(account);
    if (ch && ch.address === channel && ch.payer === cc.payer && ch.kind === (t.operator ? "operator" : "session")) return { account, ch };
    return null;
  }

  /**
   * A channel that is open on chain but not in the ledger: its open landed after CUSP stopped waiting for it. Nothing was
   * served on it, so it is taken on as new, and the payer can use it or get the deposit back.
   */
  private async recover(t: BatchTerms, cc: BatchChannelConfig, channel: string) {
    const account: AccountRef = { id: channel, session: { channel, voucher: null } };
    if (await this.cfg.engine.known(account)) return null;
    const acct = await this.cfg.rpc.getAccountInfo(channel);
    if (!acct || acct.owner !== (this.cfg.programId ?? PAYMENT_CHANNELS_PROGRAM)) return null;
    const state = decodeChannel(acct.data);
    if (state.status !== "open" || state.settled !== 0n) return null;
    if (await this.adopt(account, { payer: cc.payer, signer: cc.payerAuthorizer, kind: t.operator ? "operator" : "session", mint: t.asset, minDeposit: 1n, keepOnRefusal: true })) return null;
    return this.knownChannel(t, cc, channel);
  }

  /** Read a channel CUSP just co-signed, run admission on it and attach it to its session. Null when it was admitted. */
  private async adopt(account: AccountRef, want: { payer: string; signer: string; kind: "operator" | "session"; mint: string; minDeposit: bigint; exactDeposit?: bigint; oneRequest?: boolean; keepOnRefusal?: boolean }): Promise<string | null> {
    const channel = account.session!.channel;
    const acct = await this.cfg.rpc.getAccountInfo(channel);
    if (!acct) return "channel not found after the deposit";
    const state = decodeChannel(acct.data);
    const adm = admitChannel(state, { owner: acct.owner, address: channel, splits: this.splits }, {
      payee: this.cfg.lifecycle.publicKey,
      vault: this.cfg.vault,
      mint: want.mint,
      minGraceSecs: this.grace(),
      expectedSigner: want.signer,
      minDeposit: want.minDeposit,
      ...(want.kind === "operator" ? { maxDeposit: this.cfg.maxDepositMicro } : {}),
      programId: this.cfg.programId ?? PAYMENT_CHANNELS_PROGRAM,
    });
    const bound = state.payer === want.payer && (want.exactDeposit === undefined || state.deposit === want.exactDeposit);
    if (!adm.ok || !bound) {
      if (!want.keepOnRefusal) await this.closeNow(channel).catch(() => undefined);
      return adm.ok ? "the confirmed channel does not bind the payment" : `admission refused: ${adm.detail.join("; ")}`;
    }
    await this.cfg.engine.attachChannel(account, { address: channel, kind: want.kind, signer: want.signer, depositMicro: state.deposit.toString(), settledMicro: "0", status: "open", payer: want.payer, ...(want.kind === "session" ? { creditMicro: "0" } : {}) });
    await this.cfg.ops?.trackChannel(channel, `chan:${channel}`, this.splits, ...(want.oneRequest ? [{ oneRequest: true }] : []));
    // Session mode may have taken the channel on first, under its own rules: do not serve it under these.
    const now = await this.cfg.engine.known(account);
    if (now?.kind !== want.kind || now.payer !== want.payer) return "the channel is already in use another way";
    return null;
  }

  private async batch(p: PaymentPayload, t: BatchTerms, ceilingMicro: bigint, serve: Serve, refuse: Refuse): Promise<Response> {
    const type = p.payload.type;
    const steady = t.operator ? "authorization" : "voucher";
    if (type !== "deposit" && type !== steady) return refuse("invalid_batch_settlement_svm_payload_type", `payload type ${String(type)} is not accepted in ${t.operator ? "server" : "client"} voucher mode`);
    const { cc, channel } = checkBatchConfig(p, t, ceilingMicro);
    if (type === "deposit") {
      const known = await this.knownChannel(t, cc, channel);
      if (known) return this.batchTopUp(p, t, cc, known, ceilingMicro, serve, refuse);
      return this.batchOpen(p, t, ceilingMicro, serve, refuse);
    }
    const known = (await this.knownChannel(t, cc, channel)) ?? (await this.recover(t, cc, channel));
    if (!known) return refuse("invalid_batch_settlement_svm_channel_state", "no channel CUSP knows for this channelConfig");
    const paid = await this.batchCredential(p, t, cc, known, BigInt(known.ch.depositMicro), ceilingMicro);
    if ("code" in paid) return refuse(paid.code, paid.detail, paid.note);
    return this.batchServe(paid.account, t, cc.payer, ceilingMicro, serve, refuse, null);
  }

  /**
   * What pays for one request on an open channel. Client mode: a voucher for exactly what was charged plus this request.
   * Server mode: the payer's authorization, spent here so that it serves once.
   */
  private async batchCredential(p: PaymentPayload, t: BatchTerms, cc: BatchChannelConfig, known: { account: AccountRef; ch: { address: string; spentMicro: string } }, deposit: bigint, ceilingMicro: bigint): Promise<{ account: AccountRef } | { code: string; detail: string; note?: ChannelNote }> {
    const { account, ch } = known;
    const channel = ch.address;
    const want = BigInt(ch.spentMicro) + ceilingMicro;
    const short = async () => ({ code: "invalid_batch_settlement_svm_cumulative_exceeds_deposit", detail: `the deposit of ${deposit} does not cover the ${ch.spentMicro} charged plus this request's ${ceilingMicro}`, note: await this.noteOf(account, t) });
    if (t.operator) {
      if (want > deposit) return short();
      return (await this.spendAuthorization(p, { ...t, operator: t.operator }, cc, account, p.accepted.amount)) ? { account } : { code: "duplicate_settlement", detail: "this requestId was already used on this channel" };
    }
    const voucher = batchVoucher(p.payload.voucher, channel, cc.payerAuthorizer);
    if (BigInt(voucher.cumulative) !== want) return { code: CUMULATIVE_MISMATCH, detail: `expected maxClaimableAmount ${want} (charged ${ch.spentMicro} + ${ceilingMicro})`, note: await this.noteOf(account, t) };
    if (want > deposit) return short();
    return { account: { ...account, session: { channel, voucher, flat: true } } };
  }

  /** Checks the payer's authorization and uses it up; false when it was used before. */
  private spendAuthorization(p: PaymentPayload, t: BatchTerms & { operator: string }, cc: BatchChannelConfig, account: AccountRef, amount: string): Promise<boolean> {
    if (p.payload.voucher !== undefined) throw new X402Error("invalid_batch_settlement_svm_payload_type", "a client voucher has no place in server voucher mode");
    const { nonce } = verifyAuthorization(p.payload.authorization, { channel: account.session!.channel, payer: cc.payer, operator: t.operator, amount, maxTimeoutSeconds: t.maxTimeoutSeconds }, Math.floor(this.now() / 1000));
    return this.cfg.engine.useNonce(account, "x402-authorization", nonce, authorizationNonceTtl(t));
  }

  private async batchOpen(p: PaymentPayload, t: BatchTerms, ceilingMicro: bigint, serve: Serve, refuse: Refuse): Promise<Response> {
    const slot = BigInt(await this.cfg.rpc.getSlot());
    let voucher: ChannelVoucher | null = null;
    let v: ReturnType<typeof verifyBatchDeposit>;
    if (t.operator) {
      v = verifyBatchDeposit(p, t, ceilingMicro, slot);
      if (v.deposit > this.cfg.maxDepositMicro) return refuse("invalid_batch_settlement_svm_setup_transaction", `deposit ${v.deposit} is above the ${this.cfg.maxDepositMicro} CUSP's key may sign for`);
    } else {
      const c = verifyBatchOpen(p, t, ceilingMicro, slot);
      voucher = c.voucher;
      v = c;
    }
    const { channel, cc } = v;
    const account: AccountRef = { id: channel, session: { channel, voucher, ...(voucher ? { flat: true } : {}) } };
    // The authorization is checked before anything goes to the chain, so a payment CUSP would not serve moves no money.
    if (t.operator && !(await this.spendAuthorization(p, { ...t, operator: t.operator }, cc, account, p.accepted.amount))) return refuse("duplicate_settlement", "this requestId was already used on this channel");
    if (!(await this.cfg.engine.useNonce(account, "batch-open", channel))) return refuse("duplicate_settlement", "a deposit for this channel is already in flight");
    if (await this.cfg.rpc.getAccountInfo(channel)) {
      if (!(await this.recover(t, cc, channel))) return refuse("invalid_batch_settlement_svm_channel_state", "this channel already exists; open a new one");
      return this.batchServe(account, t, cc.payer, ceilingMicro, serve, refuse, null);
    }
    let signature: string;
    try {
      signature = await this.sendCosigned(v.open.tx);
    } catch (e) {
      return refuse("invalid_batch_settlement_svm_setup_transaction", `broadcast failed: ${chainReason(e)}`);
    }
    const why = await this.adopt(account, { payer: cc.payer, signer: cc.payerAuthorizer, kind: t.operator ? "operator" : "session", mint: t.asset, minDeposit: ceilingMicro });
    if (why) return refuse("invalid_batch_settlement_svm_channel_state", why);
    return this.batchServe(account, t, cc.payer, ceilingMicro, serve, refuse, { signature, amount: v.deposit.toString() });
  }

  /** A `deposit` on a channel CUSP serves: more escrow, and the next request paid with it. */
  private async batchTopUp(p: PaymentPayload, t: BatchTerms, cc: BatchChannelConfig, known: NonNullable<Awaited<ReturnType<FrontDoor["knownChannel"]>>>, ceilingMicro: bigint, serve: Serve, refuse: Refuse): Promise<Response> {
    const { account, ch } = known;
    const { topUp, amount } = verifyBatchTopUp(p, t, cc, ch.address);
    if (ch.status !== "open") return refuse("invalid_batch_settlement_svm_channel_closing", "the channel is closing; open a new one");
    const deposit = BigInt(ch.depositMicro) + amount;
    if (t.operator && deposit > this.cfg.maxDepositMicro) return refuse("invalid_batch_settlement_svm_setup_transaction", `a deposit of ${deposit} is above the ${this.cfg.maxDepositMicro} CUSP's key may sign for`);
    const paid = await this.batchCredential(p, t, cc, known, deposit, ceilingMicro);
    if ("code" in paid) return refuse(paid.code, paid.detail, paid.note);
    // A voucher CUSP could not claim must not cost the payer a deposit.
    const voucher = paid.account.session!.voucher;
    if (voucher) {
      const ok = checkChannelVoucher(voucher, { channel: ch.address, signer: cc.payerAuthorizer, nowSecs: Math.floor(this.now() / 1000) });
      if (!ok.ok) return refuse("invalid_batch_settlement_svm_voucher_signature", ok.reason);
    }
    if (!(await this.cfg.engine.useNonce(account, "batch-top-up", encodeBase58(topUp.tx.signatures[topUp.tx.keys.indexOf(topUp.payer)]!)))) return refuse("duplicate_settlement", "this top-up is already being settled");
    let signature: string;
    try {
      signature = await this.sendCosigned(topUp.tx);
    } catch (e) {
      return refuse("invalid_batch_settlement_svm_setup_transaction", `broadcast failed: ${chainReason(e)}`);
    }
    const acct = await this.cfg.rpc.getAccountInfo(ch.address);
    const state = acct ? decodeChannel(acct.data) : null;
    if (!state || state.status !== "open") return refuse("invalid_batch_settlement_svm_channel_state", "the channel is not open after the top-up");
    await this.cfg.engine.attachChannel(account, { address: ch.address, kind: ch.kind, signer: cc.payerAuthorizer, depositMicro: state.deposit.toString(), payer: cc.payer });
    return this.batchServe(paid.account, t, cc.payer, ceilingMicro, serve, refuse, { signature, amount: amount.toString() });
  }

  /** Close the channel now: CUSP keeps what was charged, and the rest of the deposit goes back in the same transaction. */
  private async batchRefund(p: PaymentPayload, t: BatchTerms, ceilingMicro: bigint, refuse: Refuse): Promise<Response> {
    const { cc, channel } = checkBatchConfig(p, t, ceilingMicro);
    const known = (await this.knownChannel(t, cc, channel)) ?? (await this.recover(t, cc, channel));
    if (!known) return refuse("invalid_batch_settlement_svm_channel_state", "no channel CUSP knows for this channelConfig");
    const { account, ch } = known;
    // Everything in channelConfig is public on chain, so the client proves it is the payer (section 4.3): with its voucher
    // for the accepted cumulative amount, or in server mode with an authorization for 0.
    if (t.operator) {
      if (!(await this.spendAuthorization(p, { ...t, operator: t.operator }, cc, account, "0"))) return refuse("duplicate_settlement", "this requestId was already used on this channel");
    } else {
      const voucher = batchVoucher(p.payload.voucher, channel, cc.payerAuthorizer);
      const ok = checkChannelVoucher(voucher, { channel, signer: cc.payerAuthorizer, nowSecs: Math.floor(this.now() / 1000) });
      if (!ok.ok) return refuse("invalid_batch_settlement_svm_voucher_signature", ok.reason);
      if (voucher.cumulative !== ch.spentMicro) return refuse(CUMULATIVE_MISMATCH, `a refund's voucher must be for the ${ch.spentMicro} charged`, await this.noteOf(account, t));
    }
    if (ch.status === "closed") return refuse("invalid_batch_settlement_svm_close_state", "the channel is already closed");
    const busy = await this.canClose(account);
    if (busy) return busy;
    const view = (await this.cfg.engine.view(account)).channel ?? ch;
    const deposit = BigInt(view.depositMicro);
    const closed = await this.closeNow(channel);
    const refunded = (deposit - closed.settled).toString();
    return json(200, { refunded, channel }, {
      [X402_PAYMENT_RESPONSE]: batchResponse({ success: true, payer: cc.payer, transaction: closed.signature ?? "", network: t.network, amount: refunded, charged: 0n, channel, deposit, settled: closed.settled, cumulative: BigInt(view.spentMicro) }),
    });
  }

  private async batchServe(account: AccountRef, t: BatchTerms, payer: string, ceilingMicro: bigint, serve: Serve, refuse: Refuse, deposit: { signature: string; amount: string } | null): Promise<Response> {
    const r = await this.serveOn(account, ceilingMicro, serve, !t.operator);
    if ("refused" in r) {
      const code = r.code === "channel_closing" ? "channel_closing" : r.code === "payment_required" ? "cumulative_exceeds_deposit" : "voucher_signature";
      return refuse(`invalid_batch_settlement_svm_${code}`, r.refused, await this.noteOf(account, t));
    }
    const ch = (await this.cfg.engine.view(account)).channel!;
    const billed = r.capture;
    // Other requests may have finished since: this one's cumulative is its capture's, not the channel's latest.
    const cumulative = BigInt(billed?.cumulativeMicro ?? ch.spentMicro);
    const header = batchResponse({
      success: r.billed > 0n,
      ...(r.billed > 0n ? {} : { errorReason: "the request was not served; nothing was charged" }),
      payer,
      transaction: deposit?.signature ?? "",
      network: this.cfg.x402Network,
      amount: deposit?.amount ?? "",
      charged: r.billed,
      channel: ch.address,
      deposit: BigInt(ch.depositMicro),
      settled: BigInt(ch.settledMicro),
      cumulative,
      ...(t.operator && billed?.voucher ? { voucher: wireVoucher(billed.voucher) } : {}),
    });
    return json(r.served.status, r.served.json, { ...r.served.headers, [X402_PAYMENT_RESPONSE]: header, "x-cusp-charged": r.billed.toString(), "x-cusp-channel": ch.address });
  }

  // ---------------------------------------------------------------- x402 upto

  /** One request on a channel of its own: escrow the ceiling, serve, then close with the cost and refund the rest. */
  private async upto(p: PaymentPayload, ceilingMicro: bigint, serve: Serve, refuse: Refuse): Promise<Response> {
    const t = this.uptoTerms(this.assetOf(p));
    if (ceilingMicro > this.cfg.maxDepositMicro) return refuse("unsupported_scheme", `upto is not offered above ${this.cfg.maxDepositMicro}`);
    const v = verifyUpto(p, t, ceilingMicro, BigInt(await this.cfg.rpc.getSlot()), Math.floor(this.now() / 1000));
    const account: AccountRef = { id: v.channel, session: { channel: v.channel, voucher: null } };
    if (!(await this.cfg.engine.useNonce(account, "upto-open", v.channel))) return refuse("duplicate_settlement", "this payment is already being settled");
    if (await this.cfg.rpc.getAccountInfo(v.channel)) return refuse("invalid_upto_svm_channel_already_open", "this payment was already used");
    // Tracked before it is sent: whatever happens to this request, the settlement loop returns the deposit.
    await this.cfg.ops?.trackChannel(v.channel, `chan:${v.channel}`, this.splits, { oneRequest: true });
    try {
      await this.sendCosigned(v.open.tx);
    } catch (e) {
      return refuse("invalid_upto_svm_channel_broadcast", chainReason(e));
    }
    const why = await this.adopt(account, { payer: v.payer, signer: t.receiverAuthorizer, kind: "operator", mint: t.asset, minDeposit: ceilingMicro, exactDeposit: ceilingMicro, oneRequest: true });
    if (why) return refuse("invalid_upto_svm_channel_state", why);
    const r = await this.serveOn(account, ceilingMicro, serve);
    let closed: Awaited<ReturnType<FrontDoor["closeNow"]>> | null = null;
    try {
      await this.cfg.engine.beginClose(account);
      closed = await this.closeNow(v.channel);
    } catch (e) {
      // The settlement loop closes it in a few minutes with the same voucher; the answer is not held back for that.
      console.error("front door upto close", v.channel, logged(e));
    }
    if ("refused" in r) return refuse("invalid_upto_svm_channel_state", r.refused);
    const header = closed?.signature
      ? settlementResponse(true, v.payer, closed.signature, t.network, r.billed)
      : encodeHeader({ success: false, errorReason: "settlement_pending", payer: v.payer, transaction: "", network: t.network, amount: r.billed.toString() });
    return json(r.served.status, r.served.json, { ...r.served.headers, [X402_PAYMENT_RESPONSE]: header, "x-cusp-charged": r.billed.toString(), "x-cusp-channel": v.channel });
  }

  // ---------------------------------------------------------------- x402 exact

  private async exact(p: PaymentPayload, ceilingMicro: bigint, serve: Serve, refuse: Refuse): Promise<Response> {
    const terms = this.exactTerms(this.assetOf(p));
    const v = verifyExact(p, terms, ceilingMicro);
    const account: AccountRef = { id: `x402:${v.payer}` };
    // Duplicate-settlement guard (spec "Duplicate Settlement Mitigation"): one settle per client signature.
    if (!(await this.cfg.engine.useNonce(account, "x402-exact", v.clientSignature))) return refuse("duplicate_settlement", "this payment is already being settled");
    // A request that was paid and then not served left its money here as credit. The payer's signature on this payment
    // proves who is asking, so that credit pays and the new transfer is never sent.
    const credit = BigInt((await this.cfg.engine.view(account)).creditsMicro);
    let signature = "";
    if (credit < v.amount) {
      try {
        signature = await this.sendCosigned(v.tx);
      } catch (e) {
        return refuse("invalid_exact_svm_payload_transaction_simulation_failed", chainReason(e));
      }
      // The money is in the vault: book it as this payer's credit and bill it with a fixed-price hold.
      await this.cfg.engine.grantCredits(account, v.amount);
    }
    const r = await this.serveOn(account, v.amount, serve, true);
    const paid = (extra?: Record<string, string>) => settlementResponse(true, v.payer, signature, terms.network, signature ? v.amount : 0n, extra);
    if ("refused" in r) return json(500, { error: { message: `paid but not billable: ${r.refused}`, type: "payment_error" } }, { [X402_PAYMENT_RESPONSE]: paid() });
    const left = signature && r.billed > 0n ? null : (await this.cfg.engine.view(account)).creditsMicro;
    return json(r.served.status, r.served.json, {
      ...r.served.headers,
      [X402_PAYMENT_RESPONSE]: paid(left === null ? undefined : { creditMicro: left, ...(signature ? {} : { paidFrom: "credit" }) }),
      "x-cusp-charged": r.billed.toString(),
      ...(left === null ? {} : { "x-cusp-credit-micro": left }),
    });
  }
}
