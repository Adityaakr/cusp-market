/**
 * The 402 front door for the Worker: any agent can pay per call with no CUSP account. A request that carries neither
 * an account nor a payment credential gets `402 Payment Required` with two offers:
 *
 *   - MPP `session` (`WWW-Authenticate: Payment … intent="session"`), operator-signed: the client opens a Foundation
 *     payment channel to the lifecycle key (splits 100% to the vault, the hub's leg-1 grace), CUSP co-signs as fee
 *     payer, and every later call is a `use` with the payer's bearer proof. The channel lives in a ChannelSession like
 *     any operator channel (`chan:<channel>`), and the settlement loop claims it and answers its close.
 *   - x402 v2 `exact` (`PAYMENT-REQUIRED`): one TransferChecked of the request's ceiling to the vault, co-signed by
 *     CUSP as sponsor after the static checks; the ledger bills it through a fixed-price hold.
 *
 * Ported from `gateway/src/spot/front-door.ts` (node, web3.js, in-memory sessions) to Workers: fetch RPC, the
 * engine's Durable Object ledgers for all state, and request-scoped work only (claims happen in `PaymentsOps`).
 * The caller computes each request's ceiling and supplies `serve`, which routes the call and returns its signed
 * receipt and actual cost; the front door only takes the money and keeps the books.
 */
import type { SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { admitChannel, leg1Splits } from "./admission";
import { decodeChannel, PAYMENT_CHANNELS_PROGRAM, type SplitEntry } from "./channels";
import type { CuspPaymentEngine } from "./engine";
import { makeChallenge, MppError, parseCredential, PAYMENT_RECEIPT_HEADER, PROBLEM_BASE, receipt, verifyOpen, verifyProof, wwwAuthenticate, type Credential, type SessionTerms } from "./mpp";
import { Settler, type VoucherSource } from "./settler";
import { cosignTransaction, isAddress, RpcError, type SolanaRpc, type TxSigner } from "./solana";
import { MemoryStorage } from "./storage";
import { PaymentError, type AccountRef, type Hold } from "./types";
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
  verifyBatchOpen,
  verifyExact,
  X402_PAYMENT_REQUIRED,
  X402_PAYMENT_RESPONSE,
  X402_PAYMENT_SIGNATURE,
  X402Error,
  type BatchTerms,
  type ExactTerms,
  type PaymentPayload,
} from "./x402";

export type X402Scheme = "exact" | "batch-settlement";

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
  /** The x402 schemes offered (default both; clients such as pay prefer batch-settlement when it is offered). */
  x402Schemes?: X402Scheme[];
  /** The batch-settlement deposit target CUSP suggests (default 1 USDC). */
  batchMinDepositMicro?: bigint;
  /** The settlement loop: claims MPP channels and answers their close. */
  ops?: { trackChannel(channel: string, session: string, splits: SplitEntry[]): Promise<void> };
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

  private schemes(): X402Scheme[] {
    return this.cfg.x402Schemes ?? ["batch-settlement", "exact"];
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

  exactTerms(mint = this.cfg.mint): ExactTerms {
    return { network: this.cfg.x402Network, asset: mint, decimals: this.cfg.decimals ?? 6, payTo: this.cfg.vault, feePayer: this.cfg.lifecycle.publicKey, maxTimeoutSeconds: 60 };
  }

  /** The 402 with every offer for a request whose worst case is `ceilingMicro`. */
  async challenge(url: string, ceilingMicro: bigint, why?: { problem?: ReturnType<typeof problem>; x402Error?: string }): Promise<Response> {
    const [bh, slot] = await chainNow(this.cfg.rpc);
    // One MPP challenge and one x402 offer per scheme for each accepted mint, the primary mint first.
    const mints = this.mints();
    const mpp = mints.map((m) => makeChallenge(this.cfg.challengeSecret, this.sessionTerms(m), { blockhash: bh.blockhash, slot }, this.now()));
    const accepts = mints.flatMap((m) => this.schemes().map((s) => (s === "exact" ? exactRequirements(this.exactTerms(m), ceilingMicro, bh) : batchRequirements(this.batchTerms(m), ceilingMicro, { ...bh, slot }))));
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

  // ---------------------------------------------------------------- shared

  private async sendCosigned(tx: Parameters<typeof cosignTransaction>[0]): Promise<string> {
    const wire = await cosignTransaction(tx, this.cfg.lifecycle);
    const signature = await this.cfg.rpc.sendTransaction(wire);
    await this.cfg.rpc.confirm(signature);
    return signature;
  }

  /** Bill one call: hold the ceiling, serve, capture what the receipt covers (or release). */
  private async serveOn(account: AccountRef, ceilingMicro: bigint, serve: Serve, flat = false): Promise<{ served: Served; hold: Hold; billed: bigint } | { refused: string; availableMicro: string }> {
    const requestId = crypto.randomUUID();
    const signer = account.session?.voucher?.signer;
    if (signer && (await this.cfg.isAgentKey?.(signer))) return { refused: "this key belongs to a registered agent, whose owner's rules apply: pay in session mode (x-cusp-channel, x-cusp-voucher, x-cusp-auth)", availableMicro: "0" };
    const h = await this.cfg.engine.hold(account, requestId, ceilingMicro, { flat });
    if (!h.ok) return { refused: h.reason ?? h.code ?? "refused", availableMicro: h.availableMicro };
    let served: Served;
    try {
      served = await serve({ account, requestId, ceilingMicro });
    } catch (e) {
      console.error("front door serve", requestId, logged(e));
      await this.cfg.engine.release(h.hold);
      served = { status: 502, json: { error: { message: "the request could not be served", type: "upstream_error" } }, actualMicro: 0n, receipt: null };
      return { served, hold: h.hold, billed: 0n };
    }
    if (served.status >= 400 || !served.receipt || served.actualMicro <= 0n) {
      await this.cfg.engine.release(h.hold);
      return { served, hold: h.hold, billed: 0n };
    }
    const c = await this.cfg.engine.capture(h.hold, served.actualMicro, served.receipt);
    return { served, hold: h.hold, billed: BigInt(c.billedMicro) };
  }

  private settler(): Settler {
    return new Settler(new MemoryStorage(), { rpc: this.cfg.rpc, payee: this.cfg.lifecycle, feePayer: this.cfg.lifecycle, treasuryOwner: this.cfg.treasuryOwner, programId: this.cfg.programId });
  }

  /** Close an MPP channel now: settle_and_seal with the operator's latest voucher, then distribute. */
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

  private async x402(url: string, header: string, ceilingMicro: bigint, serve: Serve): Promise<Response> {
    const refuse = (code: string, detail: string) => this.challenge(url, ceilingMicro, { x402Error: `${code}: ${detail}`, problem: problem("verification-failed", `${code}: ${detail}`) });
    try {
      const p = parsePaymentHeader(header);
      if (!this.schemes().includes(p.accepted.scheme as X402Scheme)) throw new X402Error("unsupported_scheme", `scheme ${p.accepted.scheme} is not offered`);
      if (p.accepted.scheme === "exact") return await this.exact(p, ceilingMicro, serve, refuse);
      return await this.batch(p, ceilingMicro, serve, refuse);
    } catch (e) {
      if (e instanceof X402Error) return refuse(e.code, e.message);
      throw e;
    }
  }

  // ---------------------------------------------------------------- x402 batch-settlement (client vouchers)

  private async batch(p: PaymentPayload, ceilingMicro: bigint, serve: Serve, refuse: (code: string, detail: string) => Promise<Response>): Promise<Response> {
    const t = this.batchTerms(this.assetOf(p));
    const type = p.payload.type;
    if (type === "deposit") {
      const v = verifyBatchOpen(p, t, ceilingMicro, BigInt(await this.cfg.rpc.getSlot()));
      const account: AccountRef = { id: v.channel, session: { channel: v.channel, voucher: v.voucher, flat: true } };
      if (!(await this.cfg.engine.useNonce(account, "batch-open", v.channel))) return refuse("duplicate_settlement", "a deposit for this channel is already in flight");
      if (await this.cfg.rpc.getAccountInfo(v.channel)) return refuse("invalid_batch_settlement_svm_channel_already_open", "top-ups are not offered; open a new channel");
      let signature: string;
      try {
        signature = await this.sendCosigned(v.open.tx);
      } catch (e) {
        return refuse("invalid_batch_settlement_svm_deposit_transaction", `broadcast failed: ${chainReason(e)}`);
      }
      const acct = await this.cfg.rpc.getAccountInfo(v.channel);
      if (!acct) return refuse("invalid_batch_settlement_svm_channel_state", "channel not found after the deposit");
      const state = decodeChannel(acct.data);
      const adm = admitChannel(state, { owner: acct.owner, address: v.channel, splits: this.splits }, {
        payee: t.feePayer,
        vault: this.cfg.vault,
        mint: t.asset,
        minGraceSecs: this.grace(),
        expectedSigner: v.cc.payerAuthorizer,
        minDeposit: ceilingMicro,
        programId: this.cfg.programId ?? PAYMENT_CHANNELS_PROGRAM,
      });
      if (!adm.ok) {
        await this.closeNow(v.channel).catch(() => undefined);
        return refuse("invalid_batch_settlement_svm_channel_state", `admission refused: ${adm.detail.join("; ")}`);
      }
      await this.cfg.engine.attachChannel(account, { address: v.channel, kind: "session", signer: v.cc.payerAuthorizer, depositMicro: state.deposit.toString(), settledMicro: "0", status: "open", creditMicro: "0", payer: v.cc.payer });
      await this.cfg.ops?.trackChannel(v.channel, `chan:${v.channel}`, this.splits);
      return this.batchServe(account, v.cc.payer, ceilingMicro, serve, refuse, { signature, amount: v.deposit.toString() });
    }
    const { cc, channel } = checkBatchConfig(p, t, ceilingMicro);
    const base: AccountRef = { id: channel, session: { channel, voucher: null } };
    const view = await this.cfg.engine.view(base);
    if (!view.channel || view.channel.address !== channel || view.channel.payer !== cc.payer) return refuse("invalid_batch_settlement_svm_channel_not_found", "no channel CUSP knows for this channelConfig");
    if (type === "voucher") {
      const voucher = batchVoucher(p.payload.voucher, channel, cc.payerAuthorizer);
      const want = BigInt(view.channel.spentMicro) + ceilingMicro;
      if (BigInt(voucher.cumulative) !== want) return refuse("invalid_batch_settlement_svm_cumulative_amount_mismatch", `expected maxClaimableAmount ${want} (charged ${view.channel.spentMicro} + ${ceilingMicro})`);
      return this.batchServe({ ...base, session: { channel, voucher, flat: true } }, cc.payer, ceilingMicro, serve, refuse, null);
    }
    if (type === "refund") {
      // Everything in channelConfig is public on chain, so the client proves it is the payer with its voucher for the
      // accepted cumulative amount (scheme_batch_settlement_svm.md section 4.3, REQUIRED in client mode).
      const voucher = batchVoucher(p.payload.voucher, channel, cc.payerAuthorizer);
      const ok = checkChannelVoucher(voucher, { channel, signer: cc.payerAuthorizer, nowSecs: Math.floor(this.now() / 1000) });
      if (!ok.ok) return refuse("invalid_batch_settlement_svm_voucher_signature", ok.reason);
      if (voucher.cumulative !== view.channel.spentMicro) return refuse("invalid_batch_settlement_svm_cumulative_amount_mismatch", `a refund's voucher must be for the ${view.channel.spentMicro} charged`);
      const busy = await this.canClose(base);
      if (busy) return busy;
      const deposit = BigInt(view.channel.depositMicro);
      const closed = await this.closeNow(channel);
      return json(200, { refunded: (deposit - closed.settled).toString(), channel }, {
        [X402_PAYMENT_RESPONSE]: batchResponse({ success: true, payer: cc.payer, transaction: closed.signature ?? "", network: t.network, amount: (deposit - closed.settled).toString(), charged: 0n, channel, deposit, settled: closed.settled, cumulative: BigInt(view.channel.spentMicro) }),
      });
    }
    return refuse("invalid_batch_settlement_svm_payload", `payload type ${String(type)} is not accepted in client voucher mode`);
  }

  private async batchServe(account: AccountRef, payer: string, ceilingMicro: bigint, serve: Serve, refuse: (code: string, detail: string) => Promise<Response>, deposit: { signature: string; amount: string } | null): Promise<Response> {
    const r = await this.serveOn(account, ceilingMicro, serve, true);
    if ("refused" in r) return refuse("invalid_batch_settlement_svm_voucher", r.refused);
    const view = await this.cfg.engine.view(account);
    const ch = view.channel!;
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
      cumulative: BigInt(ch.spentMicro),
    });
    return json(r.served.status, r.served.json, { ...r.served.headers, [X402_PAYMENT_RESPONSE]: header, "x-cusp-charged": r.billed.toString(), "x-cusp-channel": ch.address });
  }

  // ---------------------------------------------------------------- x402 exact

  private async exact(p: PaymentPayload, ceilingMicro: bigint, serve: Serve, refuse: (code: string, detail: string) => Promise<Response>): Promise<Response> {
    const terms = this.exactTerms(this.assetOf(p));
    const v = verifyExact(p, terms, ceilingMicro);
    const account: AccountRef = { id: `x402:${v.payer}` };
    // Duplicate-settlement guard (spec "Duplicate Settlement Mitigation"): one settle per client signature.
    if (!(await this.cfg.engine.useNonce(account, "x402-exact", v.clientSignature))) return refuse("duplicate_settlement", "this payment is already being settled");
    let signature: string;
    try {
      signature = await this.sendCosigned(v.tx);
    } catch (e) {
      return refuse("invalid_exact_svm_payload_transaction_simulation_failed", chainReason(e));
    }
    // The money is in the vault: book it as this payer's credit and bill it with a fixed-price hold.
    await this.cfg.engine.grantCredits(account, v.amount);
    const r = await this.serveOn(account, v.amount, serve, true);
    if ("refused" in r) return json(500, { error: { message: `paid but not billable: ${r.refused}`, type: "payment_error" } }, { [X402_PAYMENT_RESPONSE]: settlementResponse(true, v.payer, signature, terms.network, v.amount) });
    return json(r.served.status, r.served.json, {
      ...r.served.headers,
      [X402_PAYMENT_RESPONSE]: settlementResponse(true, v.payer, signature, terms.network, v.amount),
      "x-cusp-charged": r.billed.toString(),
    });
  }
}
