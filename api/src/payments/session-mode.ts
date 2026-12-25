/**
 * Session mode (docs/spec.md section 7): the buyer's own session key is the channel's `authorized_signer`, so CUSP
 * can never take more than the buyer signed.
 *
 *   x-cusp-channel: <channel PDA>
 *   x-cusp-voucher: base64url JSON { channel, cumulative, expiresAt: "0", signer, signature }
 *   x-cusp-auth:    v1 signer=<session key> ts=… nonce=… sig=…   over (method, path, owner = channel, channel, body)
 *
 * Receipt before voucher: the buyer signs each new cumulative voucher only after checking the previous response's
 * receipt and cost, for exactly what was billed. Request N carries the voucher through N−1; CUSP serves N on a
 * per-channel credit (`creditMicro`, at least one request's worst case) and refuses N+1 until N is paid. The settler
 * only ever claims a voucher at or below what was billed, so the buyer never pays for anything it did not receive,
 * and CUSP's exposure is one request.
 *
 * The request signature must come from the same key as the voucher; the session then checks that key against the
 * channel's `authorized_signer` (from chain at first use, through `chainSessionAdmission`). Nonces are single use.
 */
import { admitChannel, leg1Splits, type AdmissionPolicy } from "./admission";
import type { ChannelInfo } from "./channel-session";
import { decodeChannel } from "./channels";
import type { CuspPaymentEngine } from "./engine";
import { AUTH_HEADER, verifyRequestAuth } from "./request-auth";
import { isAddress, type SolanaRpc } from "./solana";
import type { AccountRef } from "./types";
import { decodeVoucherHeader } from "./voucher";

export const CHANNEL_HEADER = "x-cusp-channel";
export const VOUCHER_HEADER = "x-cusp-voucher";

/** How far CUSP serves ahead of a buyer's vouchers: about one request. */
export const sessionCreditMicro = (env: object): string => (env as { SESSION_CREDIT_MICRO?: string }).SESSION_CREDIT_MICRO ?? "250000";

export type SessionRequest =
  | { ok: true; account: AccountRef; signer: string }
  | { ok: false; status: 400 | 401 | 402; code: string; message: string };

/** Whether a request is a session-mode request (it pins a channel). */
export function isSessionRequest(headers: Headers): boolean {
  return headers.has(CHANNEL_HEADER);
}

/**
 * Authenticate a session-mode request and build the payer for the engine. `path` is the URL path the client signed
 * (e.g. `/v1/chat/completions`); `body` is the exact request body. The nonce is consumed on the channel's session.
 */
export async function sessionRequest(headers: Headers, method: string, path: string, body: string, engine: Pick<CuspPaymentEngine, "useNonce">, nowSecs = Math.floor(Date.now() / 1000)): Promise<SessionRequest> {
  const channel = headers.get(CHANNEL_HEADER) ?? "";
  if (!isAddress(channel)) return { ok: false, status: 400, code: "invalid_channel", message: `${CHANNEL_HEADER} must be a channel address (base58)` };
  const raw = headers.get(VOUCHER_HEADER);
  const voucher = raw ? decodeVoucherHeader(raw) : null;
  if (!voucher) return { ok: false, status: 402, code: "voucher_required", message: `send ${VOUCHER_HEADER}: a voucher from your session key covering what you have been billed plus this request's headroom` };
  if (voucher.channel !== channel) return { ok: false, status: 400, code: "invalid_voucher", message: `the voucher is for ${voucher.channel}, the request pins ${channel}` };
  const auth = verifyRequestAuth(headers.get(AUTH_HEADER), { method, path, owner: channel, channel, body }, nowSecs);
  if (!auth.ok) return { ok: false, status: 401, code: "unauthorized", message: auth.reason };
  if (auth.signer !== voucher.signer) return { ok: false, status: 401, code: "unauthorized", message: "the request must be signed by the voucher's session key" };
  const account: AccountRef = { id: channel, session: { channel, voucher } };
  if (!(await engine.useNonce(account, auth.signer, auth.nonce))) return { ok: false, status: 401, code: "replayed", message: "this x-cusp-auth nonce was already used" };
  return { ok: true, account, signer: auth.signer };
}

/**
 * The engine's `admitSessionChannel`: read the channel from chain and run leg-1 admission (payee = lifecycle key,
 * splits = [{vault, 10000}], grace ≥ policy). The voucher signer is whatever key the buyer bound at open.
 */
export function chainSessionAdmission(rpc: SolanaRpc, policy: Omit<AdmissionPolicy, "expectedSigner">, creditMicro = "0"): (channel: string) => Promise<ChannelInfo | { refused: string }> {
  return async (channel) => {
    const acct = await rpc.getAccountInfo(channel);
    if (!acct) return { refused: `channel ${channel} does not exist on chain` };
    let ch;
    try {
      ch = decodeChannel(acct.data);
    } catch (e) {
      return { refused: e instanceof Error ? e.message : String(e) };
    }
    const adm = admitChannel(ch, { owner: acct.owner, address: channel, splits: leg1Splits(policy.vault) }, policy);
    if (!adm.ok) return { refused: adm.detail.join("; ") };
    return { address: channel, kind: "session", signer: ch.authorizedSigner, depositMicro: ch.deposit.toString(), settledMicro: ch.settled.toString(), status: "open", creditMicro };
  };
}
