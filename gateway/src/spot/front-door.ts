/**
 * The spot lane's 402 front door: any agent can pay per call with no CUSP account.
 *
 * A request with neither an API key nor a payment credential gets `402 Payment Required` carrying two offers for the
 * Solana Foundation payment-channels program:
 *   - MPP `session` (`WWW-Authenticate: Payment ... intent="session"`), operator-signed: one channel, many calls;
 *   - x402 v2 `upto` (`PAYMENT-REQUIRED`), self-facilitated: one channel per call, closed before the response.
 * The client's retry carries its channel `open` (and, for MPP, its bearer proof on later calls). CUSP checks the
 * client-built transaction statically, co-signs as fee payer, confirms the channel, runs it through spot admission
 * (`admission.ts`, the K1 switch), serves the call, meters it, has its operator key sign the voucher for what was
 * served, and hands the voucher to the existing settler (`settler.ts`).
 *
 * Under the `strict` admission mode only the MPP offer is made (24 h grace, no splits): an x402 `upto` channel always
 * commits to splits, which `strict` refuses, so offering it would only take deposits CUSP must refund.
 */
import { randomBytes } from "node:crypto";

import { Connection, Keypair, PublicKey } from "@cusp/sdk";
import { signingKeyOf } from "@cusp/sdk/node";
import { decodePcChannel, EMPTY_SPLITS_HASH, PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER, PAYMENT_CHANNELS_PROGRAM_ID, PcChannelStatus, signPcVoucher, splitsHash, type PcChannel, type SplitEntry } from "@cusp/sdk/payment-channels";

import type { Reply } from "../shared/http";
import { promptTokens, STUB_DEFAULT_TOKENS } from "../shared/stub-llm";
import { admissionConfigFromEnv, admitChannel, assertSettlerFitsPolicy, DAY_SECS, withAdmissionConfig, type AdmissionConfig, type AdmissionPolicy } from "./admission";
import { makeChallenge, MppError, parseCredential, PROBLEM_BASE, receipt, verifyOpen, verifyProof, wwwAuthenticate, type Credential, type SessionTerms } from "./mpp-session";
import { keypairSigner, SpotSettler } from "./settler";
import { paymentRequired, SOLANA_DEVNET_CAIP2, SOLANA_MAINNET_CAIP2, uptoRequirements, UptoError, verifyUptoHeader, X402_PAYMENT_REQUIRED, X402_PAYMENT_RESPONSE, X402_PAYMENT_SIGNATURE, type UptoTerms } from "./x402-upto";

export interface UpstreamResult {
  status: number;
  json: Record<string, unknown> & { usage?: { total_tokens?: number; [k: string]: unknown } };
}

export interface FrontDoorConfig {
  connection: Connection;
  /** K1 payee key: channel payee (MPP) or zero-share payee seat (x402), fee payer and rent payer; signs `settleAndSeal`. */
  payee: Keypair;
  /** Operator key: the channels' voucher signer (MPP `operator`, x402 `receiverAuthorizer`). Never signs transactions. */
  operator: Keypair;
  /** Where x402 settlements are paid (`payTo`). */
  payout: PublicKey;
  mint: PublicKey;
  admission: AdmissionConfig;
  /** Grace offered in `standard` mode (900 s, the MPP recommendation). `strict` offers 24 h. */
  standardGraceSecs?: number;
  /** Extra splits offered in MPP challenges (standard mode only), e.g. a facilitator fee; must be allow-listed. */
  mppSplits?: SplitEntry[];
  /** CAIP-2 network for x402 and MPP network slug. */
  x402Network: string;
  mppNetwork: "mainnet" | "devnet" | "localnet";
  pricePerToken: bigint;
  suggestedDeposit: bigint;
  minimumDeposit: bigint;
  challengeSecret: Uint8Array;
  realm: string;
  /** Serve one OpenAI-compatible chat completion. */
  upstream(body: string): Promise<UpstreamResult>;
  settler?: { settleAtUnsettled: bigint; maxUnsettledAgeMs: number; tickMs: number; treasuryOwner: PublicKey };
  now?: () => number;
}

export interface FrontDoorEvent {
  at: number;
  kind: "challenge" | "refused" | "opened" | "admitted" | "served" | "settled" | "closed";
  protocol?: "x402" | "mpp";
  channel?: string;
  detail: Record<string, unknown>;
}

interface Session {
  channel: PublicKey;
  payer: string;
  challengeId: string;
  proofSignature: string;
  deposit: bigint;
  spent: bigint;
  closed: boolean;
  lock: Promise<unknown>;
}

const problem = (kind: string, detail: string) => ({ type: `${PROBLEM_BASE}${kind}`, title: kind, status: 402, detail });

export class FrontDoor {
  readonly events: FrontDoorEvent[] = [];
  readonly settler: SpotSettler;
  readonly policy: AdmissionPolicy;
  private readonly sessions = new Map<string, Session>();
  private readonly inflight = new Map<string, number>();
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly cfg: FrontDoorConfig) {
    this.now = cfg.now ?? Date.now;
    const base: AdmissionPolicy = {
      acceptablePayees: () => [cfg.payee.publicKey],
      mint: cfg.mint,
      minGraceSecs: DAY_SECS,
      expectedSigner: () => cfg.operator.publicKey,
      minDeposit: 1n,
    };
    this.policy = withAdmissionConfig(base, cfg.admission, () => [cfg.payout, cfg.payee.publicKey]);
    const s = cfg.settler ?? { settleAtUnsettled: 1_000_000n, maxUnsettledAgeMs: 300_000, tickMs: 2_000, treasuryOwner: PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER };
    assertSettlerFitsPolicy(this.policy, s);
    this.settler = new SpotSettler(cfg.connection, keypairSigner(cfg.payee), keypairSigner(cfg.payee), {
      settleAtUnsettled: s.settleAtUnsettled,
      maxUnsettledAgeMs: s.maxUnsettledAgeMs,
      treasuryOwner: s.treasuryOwner,
      now: this.now,
    });
    this.tickMs = s.tickMs;
  }
  private readonly tickMs: number;

  start(): void {
    if (this.timer) return;
    let busy = false;
    this.timer = setInterval(() => {
      if (busy) return;
      busy = true;
      this.settler.tick().finally(() => (busy = false));
    }, this.tickMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get mode() {
    return this.cfg.admission.mode;
  }

  private x402Offered(): boolean {
    return this.cfg.admission.mode === "standard";
  }

  private graceOffered(): number {
    return this.cfg.admission.mode === "strict" ? DAY_SECS : (this.cfg.standardGraceSecs ?? 900);
  }

  private sessionTerms(): SessionTerms {
    return {
      realm: this.cfg.realm,
      network: this.cfg.mppNetwork,
      currency: this.cfg.mint,
      decimals: 6,
      payee: this.cfg.payee.publicKey,
      operator: this.cfg.operator.publicKey,
      pricePerToken: this.cfg.pricePerToken,
      suggestedDeposit: this.cfg.suggestedDeposit,
      minimumDeposit: this.cfg.minimumDeposit,
      gracePeriodSeconds: this.graceOffered(),
      splits: this.cfg.admission.mode === "standard" ? (this.cfg.mppSplits ?? []) : [],
      idleTimeoutSeconds: 3_600,
      challengeTtlMs: 300_000,
    };
  }

  private uptoTerms(): UptoTerms {
    return {
      network: this.cfg.x402Network,
      asset: this.cfg.mint,
      payTo: this.cfg.payout,
      feePayer: this.cfg.payee.publicKey,
      receiverAuthorizer: this.cfg.operator.publicKey,
      withdrawDelay: this.graceOffered(),
      maxTimeoutSeconds: 300,
    };
  }

  private emit(e: Omit<FrontDoorEvent, "at">): void {
    this.events.push({ at: this.now(), ...e });
    if (this.events.length > 2_000) this.events.shift();
  }

  /** The most a request can cost: its prompt plus its completion budget, at the per-token price. */
  ceiling(raw: string): bigint | null {
    try {
      const b = JSON.parse(raw) as { messages?: { role: string; content: string }[]; max_tokens?: number };
      if (!Array.isArray(b.messages)) return null;
      const tokens = promptTokens(b.messages) + Math.max(1, b.max_tokens ?? STUB_DEFAULT_TOKENS);
      return BigInt(tokens) * this.cfg.pricePerToken;
    } catch {
      return null;
    }
  }

  private charge(result: UpstreamResult, cap: bigint): bigint {
    if (result.status >= 400) return 0n;
    const tokens = BigInt(result.json.usage?.total_tokens ?? 0);
    const cost = tokens * this.cfg.pricePerToken;
    return cost < cap ? cost : cap;
  }

  /** A 402 carrying every offer CUSP makes for this request. */
  async challenge(url: string, raw: string, why?: { problem?: ReturnType<typeof problem>; x402Error?: string }): Promise<Reply> {
    const cap = this.ceiling(raw);
    if (cap === null) return { status: 400, json: { error: { message: "body must be a chat completion request with messages", type: "invalid_request_error" } } };
    const { context, value } = await this.cfg.connection.getLatestBlockhashAndContext("confirmed");
    const hints = { blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight, slot: context.slot };
    const mpp = makeChallenge(this.cfg.challengeSecret, this.sessionTerms(), hints, this.now());
    const headers: Record<string, string> = { "www-authenticate": wwwAuthenticate(mpp), "cache-control": "no-store" };
    let json: unknown = why?.problem ?? problem("payment-required", "pay with an MPP session or x402 upto channel; no account needed");
    if (this.x402Offered()) {
      const pr = paymentRequired(url, "CUSP inference, metered per token", [uptoRequirements(this.uptoTerms(), cap, hints)], why?.x402Error);
      headers[X402_PAYMENT_REQUIRED] = Buffer.from(JSON.stringify(pr)).toString("base64");
      json = { ...pr, ...(why?.problem ? { problem: why.problem } : {}) };
    }
    this.emit({ kind: "challenge", detail: { x402: this.x402Offered(), mode: this.mode, ceiling: cap.toString() } });
    return { status: 402, headers, json };
  }

  /** Handle a front-door request. Returns null when the request is not the front door's (it carries an account). */
  async handle(headers: Record<string, string | string[] | undefined>, raw: string, url: string): Promise<Reply> {
    const sig = headers[X402_PAYMENT_SIGNATURE];
    const auth = headers.authorization;
    if (typeof sig === "string" && this.x402Offered()) return this.x402(sig, raw, url);
    if (typeof auth === "string" && auth.startsWith("Payment ")) return this.mpp(auth, raw, url);
    return this.challenge(url, raw);
  }

  // ---------------------------------------------------------------- shared chain steps

  private async channelState(channel: PublicKey): Promise<{ ch: PcChannel; owner: PublicKey } | null> {
    const info = await this.cfg.connection.getAccountInfo(channel, "confirmed");
    return info ? { ch: decodePcChannel(info.data), owner: info.owner } : null;
  }

  /** Co-sign the client's open as fee payer, broadcast, confirm, and return the confirmed channel. */
  private async coSignAndOpen(tx: import("@cusp/sdk/payment-channels").VersionedTransaction, channel: PublicKey) {
    tx.sign([this.cfg.payee]);
    const sig = await this.cfg.connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    const bh = tx.message.recentBlockhash;
    const { value } = await this.cfg.connection.getLatestBlockhashAndContext("confirmed");
    const res = await this.cfg.connection.confirmTransaction({ signature: sig, blockhash: bh, lastValidBlockHeight: value.lastValidBlockHeight }, "confirmed");
    if (res.value.err) throw new Error(`open ${sig} failed: ${JSON.stringify(res.value.err)}`);
    const state = await this.channelState(channel);
    if (!state) throw new Error("channel not found after open");
    return { signature: sig, ...state };
  }

  private dedup(key: string): boolean {
    const now = this.now();
    for (const [k, t] of this.inflight) if (now - t > 120_000) this.inflight.delete(k);
    if (this.inflight.has(key)) return false;
    this.inflight.set(key, now);
    return true;
  }

  // ---------------------------------------------------------------- x402 upto

  private async x402(header: string, raw: string, url: string): Promise<Reply> {
    const cap = this.ceiling(raw);
    if (cap === null) return { status: 400, json: { error: { message: "body must be a chat completion request with messages", type: "invalid_request_error" } } };
    const terms = this.uptoTerms();
    const refuse = (code: string, detail: string, channel?: string) => {
      this.emit({ kind: "refused", protocol: "x402", channel, detail: { code, detail } });
      return this.challenge(url, raw, { x402Error: `${code}: ${detail}`, problem: problem("verification-failed", `${code}: ${detail}`) });
    };
    let v;
    try {
      v = verifyUptoHeader(header, terms, cap, Math.floor(this.now() / 1000));
    } catch (e) {
      if (e instanceof UptoError) return refuse(e.code, e.message);
      throw e;
    }
    const key = v.channel.toBase58();
    if (await this.channelState(v.channel)) return refuse("invalid_upto_svm_channel_already_open", "this authorization's channel already exists (replay or out-of-band open)", key);
    if (!this.dedup(`upto:deposit:${terms.network}:${key}`)) return refuse("duplicate_settlement", "a deposit settle for this channel is already in flight", key);

    let opened;
    try {
      opened = await this.coSignAndOpen(v.open.tx, v.channel);
    } catch (e) {
      return refuse("invalid_upto_svm_channel_broadcast", (e as Error).message, key);
    }
    this.emit({ kind: "opened", protocol: "x402", channel: key, detail: { signature: opened.signature, deposit: v.maxAmount.toString(), payer: v.from.toBase58() } });
    const ch = opened.ch;
    const bound =
      ch.deposit === v.maxAmount &&
      ch.status === PcChannelStatus.Open &&
      ch.mint.equals(terms.asset) &&
      ch.payee.equals(terms.feePayer) &&
      ch.rentPayer.equals(terms.feePayer) &&
      ch.authorizedSigner.equals(terms.receiverAuthorizer) &&
      ch.gracePeriod === terms.withdrawDelay &&
      Buffer.from(ch.distributionHash).equals(Buffer.from(splitsHash(v.splits)));
    const adm = admitChannel(ch, opened.owner, this.policy, v.splits);
    this.settler.track(v.channel, v.splits);
    if (!bound || !adm.ok) {
      const refund = await this.settler.closeNow(v.channel).catch((e) => ({ signature: `refund failed: ${(e as Error).message}`, settled: 0n }));
      return refuse(bound ? "admission_refused" : "invalid_upto_svm_channel_state", bound ? adm.detail.join("; ") : "the confirmed channel does not bind the challenge", key).then((r) => ({
        ...r,
        headers: { ...r.headers, [X402_PAYMENT_RESPONSE]: settlementResponse(false, v!.from, refund.signature, terms.network, 0n, "admission_refused") },
      }));
    }
    this.emit({ kind: "admitted", protocol: "x402", channel: key, detail: { mode: this.mode } });

    const result = await this.cfg.upstream(raw).catch((e) => ({ status: 502, json: { error: { message: (e as Error).message } } }) as UpstreamResult);
    const actual = this.charge(result, v.maxAmount);
    if (actual > 0n) {
      const voucher = signPcVoucher(signingKeyOf(this.cfg.operator), v.channel, actual, v.expiresAt);
      this.settler.offerVoucher(voucher, { authorizedSigner: this.cfg.operator.publicKey, deposit: ch.deposit });
    }
    let closed;
    try {
      closed = await this.settler.closeNow(v.channel);
    } catch (e) {
      // The voucher is held; the settler's timer retries. The call was served, so answer it, flagged unsettled.
      this.emit({ kind: "refused", protocol: "x402", channel: key, detail: { code: "settlement_deferred", detail: (e as Error).message } });
      return { status: result.status, json: result.json, headers: { "x-cusp-charged": actual.toString(), "x-cusp-settlement": "deferred" } };
    }
    this.emit({ kind: "settled", protocol: "x402", channel: key, detail: { amount: actual.toString(), refunded: (v.maxAmount - actual).toString(), signature: closed.signature } });
    return {
      status: result.status,
      json: result.json,
      headers: {
        [X402_PAYMENT_RESPONSE]: settlementResponse(result.status < 400, v.from, closed.signature, terms.network, actual),
        "x-cusp-charged": actual.toString(),
        "x-cusp-channel": key,
      },
    };
  }

  // ---------------------------------------------------------------- MPP session

  private async mpp(authorization: string, raw: string, url: string): Promise<Reply> {
    const refuse = (e: MppError, channel?: string) => {
      this.emit({ kind: "refused", protocol: "mpp", channel, detail: { code: e.problem, detail: e.message } });
      return this.challenge(url, raw, { problem: problem(e.problem, e.message) });
    };
    let cred: Credential;
    try {
      cred = parseCredential(authorization, this.cfg.challengeSecret, this.now());
    } catch (e) {
      if (e instanceof MppError) return refuse(e);
      throw e;
    }
    const action = cred.payload.action;
    try {
      if (action === "open") return await this.mppOpen(cred, raw, url);
      const channelId = String(cred.payload.channelId ?? "");
      const s = this.sessions.get(channelId);
      if (!s) throw new MppError("verification-failed", "no open session for this channel");
      const proof = verifyProof(cred.payload.authentication, channelId);
      if (proof.payer !== s.payer || proof.challengeId !== s.challengeId || proof.signature !== s.proofSignature || cred.challenge.id !== s.challengeId) {
        throw new MppError("verification-failed", "bearer proof is not the one bound to this channel at open");
      }
      if (s.closed) throw new MppError("verification-failed", "session is closed");
      if (action === "use") return await this.serveOnSession(s, cred, raw, url);
      if (action === "close") return await this.mppClose(s, cred);
      throw new MppError("verification-failed", `action ${String(action)} is not supported on an operator-signed session`);
    } catch (e) {
      if (e instanceof MppError) return refuse(e, String(cred.payload.channelId ?? ""));
      throw e;
    }
  }

  private async mppOpen(cred: Credential, raw: string, url: string): Promise<Reply> {
    const terms = this.sessionTerms();
    const slot = BigInt(await this.cfg.connection.getSlot("confirmed"));
    const v = verifyOpen(cred, terms, slot);
    const key = v.channel.toBase58();
    if (this.sessions.has(key) || (await this.channelState(v.channel))) throw new MppError("verification-failed", "this channel is already open (replayed open)");
    if (!this.dedup(`mpp:open:${key}`)) throw new MppError("verification-failed", "an open for this channel is already in flight");
    let opened;
    try {
      opened = await this.coSignAndOpen(v.open.tx, v.channel);
    } catch (e) {
      throw new MppError("verification-failed", `open failed on chain: ${(e as Error).message}`);
    }
    this.emit({ kind: "opened", protocol: "mpp", channel: key, detail: { signature: opened.signature, deposit: v.deposit.toString(), payer: v.payer.toBase58() } });
    const ch = opened.ch;
    const bound =
      ch.payer.equals(v.payer) &&
      ch.payee.equals(terms.payee) &&
      ch.mint.equals(terms.currency) &&
      ch.deposit === v.deposit &&
      ch.gracePeriod === terms.gracePeriodSeconds &&
      ch.authorizedSigner.equals(terms.operator) &&
      ch.rentPayer.equals(terms.payee) &&
      ch.status === PcChannelStatus.Open &&
      ch.closureStartedAt === 0n &&
      Buffer.from(ch.distributionHash).equals(Buffer.from(v.splits.length ? splitsHash(v.splits) : EMPTY_SPLITS_HASH));
    const adm = admitChannel(ch, opened.owner, this.policy, v.splits);
    this.settler.track(v.channel, v.splits);
    if (!bound || !adm.ok) {
      await this.settler.closeNow(v.channel).catch(() => undefined);
      throw new MppError("verification-failed", bound ? `admission refused: ${adm.detail.join("; ")}` : "the confirmed channel does not bind the challenge");
    }
    this.emit({ kind: "admitted", protocol: "mpp", channel: key, detail: { mode: this.mode } });
    const s: Session = { channel: v.channel, payer: v.payer.toBase58(), challengeId: cred.challenge.id, proofSignature: v.proof.signature, deposit: ch.deposit, spent: 0n, closed: false, lock: Promise.resolve() };
    this.sessions.set(key, s);
    return this.serveOnSession(s, cred, raw, url);
  }

  /** Serve one call on a session: reserve its ceiling, serve, meter, sign the operator voucher, hand it to the settler. */
  private serveOnSession(s: Session, cred: Credential, raw: string, url: string): Promise<Reply> {
    const run = async (): Promise<Reply> => {
      const cap = this.ceiling(raw);
      if (cap === null) return { status: 400, json: { error: { message: "body must be a chat completion request with messages", type: "invalid_request_error" } } };
      const state = await this.channelState(s.channel);
      if (!state || state.ch.status !== PcChannelStatus.Open) {
        s.closed = true;
        throw new MppError("verification-failed", "the channel is no longer open on chain");
      }
      if (s.spent + cap > s.deposit) throw new MppError("verification-failed", `channel has ${s.deposit - s.spent} left; this call can cost up to ${cap}: open a new session`);
      const result = await this.cfg.upstream(raw).catch((e) => ({ status: 502, json: { error: { message: (e as Error).message } } }) as UpstreamResult);
      const actual = this.charge(result, cap);
      if (actual > 0n) {
        s.spent += actual;
        const voucher = signPcVoucher(signingKeyOf(this.cfg.operator), s.channel, s.spent);
        this.settler.offerVoucher(voucher, { authorizedSigner: this.cfg.operator.publicKey, deposit: s.deposit });
      }
      this.emit({ kind: "served", protocol: "mpp", channel: s.channel.toBase58(), detail: { charged: actual.toString(), spent: s.spent.toString(), url } });
      return {
        status: result.status,
        json: result.json,
        headers: {
          "payment-receipt": receipt({ channelId: s.channel.toBase58(), challengeId: cred.challenge.id, acceptedCumulative: s.spent, spent: s.spent, idleTimeoutSeconds: 3_600 }, this.now()),
          "x-cusp-charged": actual.toString(),
          "x-cusp-channel": s.channel.toBase58(),
        },
      };
    };
    const next = s.lock.then(run, run);
    s.lock = next.catch(() => undefined);
    return next;
  }

  private async mppClose(s: Session, cred: Credential): Promise<Reply> {
    s.closed = true;
    const closed = await this.settler.closeNow(s.channel);
    this.emit({ kind: "closed", protocol: "mpp", channel: s.channel.toBase58(), detail: { settled: closed.settled.toString(), signature: closed.signature } });
    return {
      json: { closed: true, channel: s.channel.toBase58(), settled: closed.settled.toString(), refunded: (s.deposit - closed.settled).toString(), signature: closed.signature },
      headers: {
        "payment-receipt": receipt(
          { channelId: s.channel.toBase58(), challengeId: cred.challenge.id, acceptedCumulative: s.spent, spent: closed.settled, idleTimeoutSeconds: 3_600, txHash: closed.signature, refunded: s.deposit - closed.settled },
          this.now(),
        ),
      },
    };
  }

  /** Close every open session cooperatively (operator shutdown, or the e2e's end). */
  async closeAll(): Promise<void> {
    for (const s of this.sessions.values()) {
      if (s.closed) continue;
      s.closed = true;
      await this.settler.closeNow(s.channel).catch(() => undefined);
    }
  }

  sessionsView() {
    return [...this.sessions.values()].map((s) => ({ channel: s.channel.toBase58(), payer: s.payer, deposit: s.deposit.toString(), spent: s.spent.toString(), closed: s.closed }));
  }
}

function settlementResponse(success: boolean, payer: PublicKey, transaction: string, network: string, amount: bigint, errorReason?: string): string {
  return Buffer.from(JSON.stringify({ success, ...(errorReason ? { errorReason } : {}), payer: payer.toBase58(), transaction, network, amount: amount.toString() })).toString("base64");
}

/**
 * The gateway's front door from the environment, or null when `CUSP_SPOT_FRONT_DOOR` is not `1`:
 *   CUSP_SPOT_PAYEE_KEY (keypair file: K1 payee, fee payer), CUSP_SPOT_OPERATOR_KEY (keypair file: voucher signer),
 *   CUSP_SPOT_PAYOUT (base58 x402 payTo), CUSP_SPOT_UPSTREAM (an OpenAI-compatible base URL that serves the call),
 *   CUSP_SPOT_PRICE_PER_TOKEN (base units, 50), CUSP_SPOT_CHALLENGE_SECRET (64 hex chars; random per process if unset,
 *   so challenges do not survive a restart), plus the K1 admission switch (`admissionConfigFromEnv`).
 */
export function frontDoorFromEnv(
  env: Record<string, string | undefined>,
  o: { connection: Connection; mint: PublicKey; cluster: string; loadKeypair: (path: string) => Keypair },
): FrontDoor | null {
  if (env.CUSP_SPOT_FRONT_DOOR !== "1") return null;
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`CUSP_SPOT_FRONT_DOOR=1 needs ${k}`);
    return v;
  };
  const upstreamUrl = need("CUSP_SPOT_UPSTREAM").replace(/\/$/, "");
  const secretHex = env.CUSP_SPOT_CHALLENGE_SECRET;
  if (secretHex && !/^[0-9a-f]{64}$/i.test(secretHex)) throw new Error("CUSP_SPOT_CHALLENGE_SECRET must be 64 hex characters");
  const mainnet = o.cluster.startsWith("mainnet");
  const door = new FrontDoor({
    connection: o.connection,
    payee: o.loadKeypair(need("CUSP_SPOT_PAYEE_KEY")),
    operator: o.loadKeypair(need("CUSP_SPOT_OPERATOR_KEY")),
    payout: new PublicKey(need("CUSP_SPOT_PAYOUT")),
    mint: o.mint,
    admission: admissionConfigFromEnv(env),
    x402Network: mainnet ? SOLANA_MAINNET_CAIP2 : SOLANA_DEVNET_CAIP2,
    mppNetwork: mainnet ? "mainnet" : o.cluster === "devnet" ? "devnet" : "localnet",
    pricePerToken: BigInt(env.CUSP_SPOT_PRICE_PER_TOKEN ?? "50"),
    suggestedDeposit: 1_000_000n,
    minimumDeposit: 100_000n,
    challengeSecret: secretHex ? Buffer.from(secretHex, "hex") : randomBytes(32),
    realm: env.CUSP_SPOT_REALM ?? "cusp-spot",
    upstream: async (raw) => {
      const res = await fetch(`${upstreamUrl}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: raw });
      return { status: res.status, json: (await res.json()) as UpstreamResult["json"] };
    },
    settler: { settleAtUnsettled: 1_000_000n, maxUnsettledAgeMs: 300_000, tickMs: 5_000, treasuryOwner: PAYMENT_CHANNELS_MAINNET_TREASURY_OWNER },
  });
  door.start();
  return door;
}
