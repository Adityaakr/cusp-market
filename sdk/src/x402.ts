/**
 * x402 v2 client for CUSP, `exact` scheme on Solana: pay one request from a wallet with no API key.
 *
 *   1. send the request with no key; the gateway answers 402 with PAYMENT-REQUIRED (base64 JSON, `accepts`);
 *   2. pick the `exact` offer for a mint the wallet holds, refusing it if its amount is above the spend cap;
 *   3. build a version 0 transaction: SetComputeUnitLimit, SetComputeUnitPrice, one TransferChecked of `amount` to the
 *      associated token account of `payTo`, fee payer = the gateway's sponsor (`extra.feePayer`), blockhash from
 *      `extra.recentBlockhash`; the wallet signs only as the transfer authority (no RPC needed);
 *   4. resend with PAYMENT-SIGNATURE; the 200 carries the answer, the `cusp` receipt and PAYMENT-RESPONSE;
 *   5. check the receipt against the request sent and the answer received.
 *
 * With `scheme: "upto"` the same steps escrow the ceiling in a one-request payment channel instead: the gateway charges
 * what the answer cost and returns the rest before it answers (`buildUptoPayment`). For many requests, open one channel
 * for all of them: `X402Session` in `@cusp/sdk/x402-session`.
 *
 * The gateway's checks are in api/src/payments/x402.ts (`verifyExact`); api/test/x402-client.test.ts runs this
 * builder against them.
 */
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { CUSP_API_URL, type ChatCompletion, type ChatRequest } from "./api";
import { checkCompletion, type CuspMeta } from "./response";
import { decodeB64Json, encodeB64Json, type CheckResult } from "./receipt-v1";
import { buildUptoPayment } from "./x402-session";

export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
/** CUSP USDC, then Circle USDC (Solana devnet mints the gateway accepts). */
export const DEFAULT_ASSETS = ["2Q1KG8qHz6xvzxcLCERcSRpUUKbnTnyLZmprzfXEYNum", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"];

export interface X402Offer {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { feePayer?: string; recentBlockhash?: string; lastValidBlockHeight?: string; [k: string]: unknown };
}

export interface PaymentRequired {
  x402Version: number;
  error?: string;
  resource?: { url: string; description?: string };
  accepts: X402Offer[];
}

export interface PaymentResponse {
  success: boolean;
  payer: string;
  transaction: string;
  network: string;
  amount: string;
  errorReason?: string;
}

export class X402SpendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "X402SpendError";
  }
}

export function associatedTokenAddress(mint: PublicKey, owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];
}

export function parsePaymentRequired(headerOrBody: string | unknown): PaymentRequired {
  const pr = (typeof headerOrBody === "string" ? decodeB64Json<PaymentRequired>(headerOrBody) : headerOrBody) as PaymentRequired;
  if (!pr || pr.x402Version !== 2 || !Array.isArray(pr.accepts)) throw new Error("not an x402 v2 PaymentRequired");
  return pr;
}

/** The `exact` offer to pay: the first of `assets` (in order) that is offered, refused if above `maxMicro`. */
export function selectExact(pr: PaymentRequired, opts: { maxMicro: bigint; assets?: string[] }): X402Offer {
  return selectOffer(pr, "exact", opts);
}

/** As `selectExact`, for either one-request scheme. */
export function selectOffer(pr: PaymentRequired, scheme: "exact" | "upto", opts: { maxMicro: bigint; assets?: string[] }): X402Offer {
  const assets = opts.assets ?? DEFAULT_ASSETS;
  const those = pr.accepts.filter((a) => a.scheme === scheme);
  const offer = assets.map((asset) => those.find((a) => a.asset === asset)).find(Boolean);
  if (!offer) throw new Error(`no ${scheme} offer for ${assets.join(" or ")}; offered: ${pr.accepts.map((a) => `${a.scheme}/${a.asset}`).join(", ")}`);
  const amount = BigInt(offer.amount);
  if (amount > opts.maxMicro) throw new X402SpendError(`price ${amount} micro-USDC is above the cap of ${opts.maxMicro}; lower max_tokens or raise the cap`);
  return offer;
}

/**
 * The signed `exact` payment for an offer, as the PAYMENT-SIGNATURE header value. Two payments of the same price
 * under the same blockhash would otherwise be the same transaction, which the gateway refuses as a duplicate, so the
 * compute unit limit carries a random offset (20000 to 29999 units, far under the 400000 the scheme allows).
 */
export function buildExactPayment(offer: X402Offer, payer: Keypair, opts: { decimals?: number; computeUnitLimit?: number; microLamportsPerCu?: number; blockhash?: string } = {}): string {
  const feePayer = offer.extra.feePayer;
  const blockhash = opts.blockhash ?? offer.extra.recentBlockhash;
  if (!feePayer) throw new Error("the offer names no fee payer");
  if (!blockhash) throw new Error("the offer carries no recent blockhash");
  const mint = new PublicKey(offer.asset);
  const source = associatedTokenAddress(mint, payer.publicKey);
  const destination = associatedTokenAddress(mint, new PublicKey(offer.payTo));
  const data = new Uint8Array(10);
  data[0] = 12; // TransferChecked
  new DataView(data.buffer).setBigUint64(1, BigInt(offer.amount), true);
  data[9] = opts.decimals ?? 6;
  const transfer = new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
    ],
    data: Buffer.from(data),
  });
  const message = new TransactionMessage({
    payerKey: new PublicKey(feePayer),
    recentBlockhash: blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: opts.computeUnitLimit ?? 20_000 + (crypto.getRandomValues(new Uint16Array(1))[0]! % 10_000) }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: opts.microLamportsPerCu ?? 1 }),
      transfer,
    ],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([payer]);
  const wire = Buffer.from(tx.serialize()).toString("base64");
  return encodeB64Json({ x402Version: 2, accepted: offer, payload: { transaction: wire } });
}

export interface X402ClientOptions {
  /** The paying wallet: it holds the mint and signs the transfer. It needs no SOL; the gateway pays the fee. */
  payer: Keypair;
  baseUrl?: string;
  /** Total micro-USDC this client may pay, across requests. Required: there is no default cap. */
  maxTotalMicro: bigint;
  /** Most micro-USDC for one request (default: the total cap). */
  maxPerRequestMicro?: bigint;
  /** Mints to pay in, in order of preference (default CUSP USDC, then Circle USDC). */
  assets?: string[];
  /** `exact` (default) pays the quoted ceiling; `upto` escrows it and pays what the answer cost. */
  scheme?: "exact" | "upto";
  fetch?: typeof fetch;
}

export interface X402ChatResult {
  completion: ChatCompletion;
  cusp: CuspMeta | null;
  /** The receipt and countersignature checked against the request sent and the answer received. */
  check: CheckResult;
  /** What the price discovery offered and what was paid, micro-USDC. */
  quotedMicro: string;
  paidMicro: string;
  asset: string;
  payment: PaymentResponse | null;
  spentMicro: string;
}

/** Pay-per-request chat over x402 with a hard spend cap. */
export class X402Client {
  readonly baseUrl: string;
  private spent = 0n;
  private readonly doFetch: typeof fetch;

  constructor(private readonly opts: X402ClientOptions) {
    if (opts.maxTotalMicro <= 0n) throw new Error("maxTotalMicro must be above 0");
    this.baseUrl = (opts.baseUrl ?? CUSP_API_URL).replace(/\/+$/, "").replace(/\/v1$/, "");
    this.doFetch = opts.fetch ?? fetch;
  }

  get spentMicro(): bigint {
    return this.spent;
  }

  get remainingMicro(): bigint {
    return this.opts.maxTotalMicro - this.spent;
  }

  /** Price discovery only: the 402 for this request, nothing paid. */
  async quote(request: ChatRequest): Promise<PaymentRequired> {
    const res = await this.post(request, {});
    if (res.status !== 402) throw new Error(`expected a 402 with a price, got ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return this.readRequired(res);
  }

  async chat(request: ChatRequest): Promise<X402ChatResult> {
    const body: ChatRequest = { ...request, stream: false };
    const first = await this.post(body, {});
    if (first.status !== 402) throw new Error(`expected a 402 with a price, got ${first.status}: ${(await first.text()).slice(0, 300)}`);
    const pr = await this.readRequired(first);
    const perRequest = this.opts.maxPerRequestMicro ?? this.opts.maxTotalMicro;
    const cap = perRequest < this.remainingMicro ? perRequest : this.remainingMicro;
    const scheme = this.opts.scheme ?? "exact";
    const offer = selectOffer(pr, scheme, { maxMicro: cap, assets: this.opts.assets });
    const header = scheme === "upto" ? buildUptoPayment(offer, this.opts.payer) : buildExactPayment(offer, this.opts.payer);
    this.spent += BigInt(offer.amount); // counted once signed: a signed transfer can be settled
    const res = await this.post(body, { "payment-signature": header });
    const text = await res.text();
    const pay = res.headers.get("payment-response");
    const payment = pay ? decodeB64Json<PaymentResponse>(pay) : null;
    // What was paid. `exact`: the transfer, or nothing when an earlier payment's credit covered it; the cap still counts
    // it, because a signed transfer can be settled. `upto`: the cost; the rest of the ceiling stops counting against the
    // cap once the gateway names the transaction that returned it.
    let paid = BigInt(offer.amount);
    const stated = payment && /^\d+$/.test(payment.amount) ? BigInt(payment.amount) : null;
    if (stated !== null && payment!.success && stated <= paid && (scheme === "upto" ? payment!.transaction !== "" : stated === 0n)) {
      if (scheme === "upto") this.spent -= paid - stated;
      paid = stated;
    }
    if (!res.ok) throw new Error(`paid request failed ${res.status}: ${text.slice(0, 400)}`);
    const completion = JSON.parse(text) as ChatCompletion;
    const checked = checkCompletion(completion, { request: body });
    if (scheme === "upto") {
      const billed = checked.cusp?.costMicro ?? null;
      checked.checks.push({ name: "charge matches the receipt", ok: stated !== null && billed === stated.toString(), detail: `${stated} against ${billed} billed` });
      checked.ok &&= checked.checks.at(-1)!.ok;
    }
    return {
      completion,
      cusp: checked.cusp,
      check: { ok: checked.ok, checks: checked.checks },
      quotedMicro: offer.amount,
      paidMicro: paid.toString(),
      asset: offer.asset,
      payment,
      spentMicro: this.spent.toString(),
    };
  }

  private post(body: ChatRequest, headers: Record<string, string>): Promise<Response> {
    return this.doFetch(`${this.baseUrl}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  }

  private async readRequired(res: Response): Promise<PaymentRequired> {
    const header = res.headers.get("payment-required");
    if (header) return parsePaymentRequired(header);
    return parsePaymentRequired(await res.json());
  }
}
