/**
 * A wallet account's leg-1 payment channel over HTTP (docs/spec.md sections 7 and 9):
 *
 *   POST /v1/account/channel/open   { depositMicro, signer?, mint? }  -> an unsigned `open` for the wallet to sign
 *   POST /v1/account/channel/open   { channel }                      -> attach (or refresh) the channel once it is on chain
 *   POST /v1/account/channel/topup  { amountMicro, channel? }         -> an unsigned `top_up` for the wallet to sign
 *   POST /v1/account/channel/close  { channel? }                      -> CUSP settles and closes it now
 *
 * CUSP never holds the buyer's key: open and top-up return transactions with the wallet as fee payer and only
 * signer, and nothing is metered on a channel until it is on chain and passes leg-1 admission (payee = CUSP's
 * lifecycle key, splits exactly `[{ vault, 10000 }]`, grace at least 3600 s, an accepted mint, and the voucher signer
 * CUSP's operator key for operator mode). Without `signer` the channel is operator mode: CUSP's operator key signs
 * a voucher for exactly what each request cost, so the deposit is capped (default 5 USDC). With `signer` (the
 * buyer's session key) it is session mode, used with the `x-cusp-channel` headers and admitted at first use; open
 * still builds it, and confirming it checks it, but it is not attached to the account.
 */
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { hexSeed, type Env } from "./env";
import { admitChannel, leg1Splits } from "./payments/admission";
import { DEFAULT_OPERATOR_DEPOSIT_CAP_MICRO, type ChannelInfo } from "./payments/channel-session";
import { decodeChannel, openIx, PAYMENT_CHANNELS_PROGRAM, requestCloseIx, topUpIx, type PcChannel } from "./payments/channels";
import { paymentMints, primaryMint } from "./payments/mints";
import { compactU16, compileLegacyMessage, concat, isAddress, toBase64, type Instruction, type SolanaRpc } from "./payments/solana";

export const LEG1_GRACE_SECS = 3600;

export interface ChannelConfig {
  /** CUSP's lifecycle key: every leg-1 channel's payee. */
  payee: string;
  /** CUSP's operator key: the voucher signer of operator-mode channels. */
  operator: string;
  vault: string;
  mints: string[];
  primaryMint: string;
  operatorCapMicro: bigint;
  programId: string;
}

type ChannelEnv = Env & { LIFECYCLE_KEY?: string; OPERATOR_KEY?: string; PAYMENTS_VAULT?: string; SOLANA_RPC_URL?: string; OPERATOR_DEPOSIT_CAP_MICRO?: string; PAYMENT_CHANNELS_PROGRAM?: string };

/** The channel settings this gateway runs with, or null when leg-1 payments are not configured. */
export function channelConfig(env: Env): ChannelConfig | null {
  const e = env as ChannelEnv;
  if (!e.LIFECYCLE_KEY || !e.OPERATOR_KEY || !e.PAYMENTS_VAULT || !e.SOLANA_RPC_URL) return null;
  return {
    payee: publicKeyOf(hexSeed(e.LIFECYCLE_KEY)),
    operator: publicKeyOf(hexSeed(e.OPERATOR_KEY)),
    vault: e.PAYMENTS_VAULT,
    mints: paymentMints(env),
    primaryMint: primaryMint(env),
    operatorCapMicro: e.OPERATOR_DEPOSIT_CAP_MICRO ? BigInt(e.OPERATOR_DEPOSIT_CAP_MICRO) : DEFAULT_OPERATOR_DEPOSIT_CAP_MICRO,
    programId: e.PAYMENT_CHANNELS_PROGRAM ?? PAYMENT_CHANNELS_PROGRAM,
  };
}

/** A transaction with empty signature slots, for a wallet to sign: what every wallet adapter's `signTransaction` takes. */
export function unsignedTransaction(feePayer: string, instructions: Instruction[], recentBlockhash: string): { transaction: string; signers: string[] } {
  const msg = compileLegacyMessage(feePayer, instructions, recentBlockhash);
  const wire = concat(compactU16(msg.signers.length), new Uint8Array(64 * msg.signers.length), msg.bytes);
  return { transaction: toBase64(wire), signers: msg.signers };
}

export class ChannelRequestError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const micro = (s: unknown, name: string): bigint => {
  if (typeof s !== "string" || !/^[0-9]{1,18}$/.test(s) || BigInt(s) <= 0n) throw new ChannelRequestError(400, "invalid_parameter", `${name} must be a positive whole number of micro-USDC, as a string`);
  return BigInt(s);
};

function randomSalt(): bigint {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return new DataView(b.buffer).getBigUint64(0, true);
}

/** Build the `open` for `account` to sign. */
export async function buildOpen(cfg: ChannelConfig, rpc: Pick<SolanaRpc, "getSlot" | "getLatestBlockhash">, account: string, body: { depositMicro?: unknown; signer?: unknown; mint?: unknown }) {
  const deposit = micro(body.depositMicro, "depositMicro");
  const mint = body.mint === undefined ? cfg.primaryMint : String(body.mint);
  if (!cfg.mints.includes(mint)) throw new ChannelRequestError(400, "invalid_mint", `mint must be one of ${cfg.mints.join(", ")}`);
  let signer = cfg.operator;
  if (body.signer !== undefined) {
    if (typeof body.signer !== "string" || !isAddress(body.signer)) throw new ChannelRequestError(400, "invalid_parameter", "signer must be the buyer's session public key (base58)");
    if (body.signer === cfg.operator) throw new ChannelRequestError(400, "invalid_parameter", "leave signer out for an operator-mode channel");
    signer = body.signer;
  }
  const mode = signer === cfg.operator ? "operator" : "session";
  if (mode === "operator" && deposit > cfg.operatorCapMicro) {
    throw new ChannelRequestError(400, "deposit_over_cap", `an operator-mode deposit is at most ${cfg.operatorCapMicro} micro-USDC, because CUSP's key can sign all of it; use a session key (signer) for more`);
  }
  const salt = randomSalt();
  const [openSlot, { blockhash, lastValidBlockHeight }] = await Promise.all([rpc.getSlot(), rpc.getLatestBlockhash()]);
  const { ix, channel } = openIx({
    payer: account,
    rentPayer: account,
    payee: cfg.payee,
    mint,
    authorizedSigner: signer,
    salt,
    openSlot: BigInt(openSlot),
    deposit,
    gracePeriod: LEG1_GRACE_SECS,
    splits: leg1Splits(cfg.vault),
    programId: cfg.programId,
  });
  return {
    ...unsignedTransaction(account, [ix], blockhash),
    lastValidBlockHeight,
    channel,
    mode,
    mint,
    depositMicro: deposit.toString(),
    signer,
    payee: cfg.payee,
    gracePeriodSecs: LEG1_GRACE_SECS,
    next: "sign and send the transaction, then POST /v1/account/channel/open { channel } to attach it",
  };
}

/** Read a channel the account opened and check it against leg-1 admission. */
export async function readOwnChannel(cfg: ChannelConfig, rpc: Pick<SolanaRpc, "getAccountInfo">, account: string, channel: string): Promise<{ ch: PcChannel; info: ChannelInfo; mode: "operator" | "session" }> {
  if (!isAddress(channel)) throw new ChannelRequestError(400, "invalid_parameter", "channel must be a channel address (base58)");
  const acct = await rpc.getAccountInfo(channel);
  if (!acct) throw new ChannelRequestError(404, "channel_not_found", `channel ${channel} is not on chain yet: send the open transaction first, or wait for it to confirm`);
  let ch: PcChannel;
  try {
    ch = decodeChannel(acct.data);
  } catch (e) {
    throw new ChannelRequestError(409, "channel_refused", e instanceof Error ? e.message : String(e));
  }
  if (ch.payer !== account) throw new ChannelRequestError(409, "not_your_channel", "this channel was opened by another wallet");
  const mode = ch.authorizedSigner === cfg.operator ? "operator" : "session";
  const adm = admitChannel(
    ch,
    { owner: acct.owner, address: channel, splits: leg1Splits(cfg.vault) },
    { payee: cfg.payee, vault: cfg.vault, mint: cfg.primaryMint, mints: cfg.mints, minGraceSecs: LEG1_GRACE_SECS, programId: cfg.programId, ...(mode === "operator" ? { expectedSigner: cfg.operator, maxDeposit: cfg.operatorCapMicro } : {}) },
  );
  if (!adm.ok) throw new ChannelRequestError(409, "channel_refused", adm.detail.join("; "));
  if (ch.status !== "open") throw new ChannelRequestError(409, "channel_not_open", `channel is ${ch.status}`);
  return { ch, mode, info: { address: channel, kind: mode, signer: ch.authorizedSigner, depositMicro: ch.deposit.toString(), settledMicro: ch.settled.toString(), status: "open", payer: ch.payer } };
}

/** Build the `top_up` for `account` to sign. */
export async function buildTopUp(cfg: ChannelConfig, rpc: Pick<SolanaRpc, "getAccountInfo" | "getLatestBlockhash">, account: string, channel: string, amountRaw: unknown) {
  const amount = micro(amountRaw, "amountMicro");
  const { ch, mode } = await readOwnChannel(cfg, rpc, account, channel);
  if (mode === "operator" && ch.deposit + amount > cfg.operatorCapMicro) {
    throw new ChannelRequestError(400, "deposit_over_cap", `this top-up would take the operator-mode deposit to ${ch.deposit + amount} micro-USDC, above the ${cfg.operatorCapMicro} cap`);
  }
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash();
  return {
    ...unsignedTransaction(account, [topUpIx(channel, account, ch.mint, amount, undefined, cfg.programId)], blockhash),
    lastValidBlockHeight,
    channel,
    mode,
    amountMicro: amount.toString(),
    depositMicro: (ch.deposit + amount).toString(),
    next: "sign and send the transaction, then POST /v1/account/channel/open { channel } to refresh the deposit",
  };
}

/** The wallet's own `request_close`, for a channel CUSP does not track (it then waits out the grace, seals and withdraws). */
export async function buildRequestClose(cfg: ChannelConfig, rpc: Pick<SolanaRpc, "getLatestBlockhash">, account: string, channel: string) {
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash();
  return { ...unsignedTransaction(account, [requestCloseIx(channel, account, cfg.programId)], blockhash), lastValidBlockHeight };
}
