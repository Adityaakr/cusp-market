/**
 * `GET /v1/node/vouchers` (docs/spec.md section 7): the latest leg-2 voucher for this provider, so a node that was
 * offline when a `voucher` frame was sent still gets paid. The request is signed by the node's receipt key with
 * `x-cusp-auth` (sdk/src/request-auth.ts; owner = the provider authority, no channel, empty body). The answer is a
 * voucher (`{ channel, cumulative, expiresAt, signer, signature }`, optionally under `voucher`), or 404 when the
 * provider has none.
 */
import type { VoucherFrame } from "@cusp/sdk/node-protocol";
import { randomNonceHex, sha256Hex, signDetached } from "@cusp/sdk/receipt-v1";

import type { Fetch } from "./engines/types";
import type { KeyFile } from "./keys";

/** `requestAuthMessage` of sdk/src/request-auth.ts, without its web3.js dependency (test/unit.test.ts checks they agree). */
export function requestAuthMessage(f: { method: string; path: string; owner: string; channel: string | null; body: string; ts: number; nonce: string }): Uint8Array {
  return new TextEncoder().encode(["CUSP-REQUEST", f.method.toUpperCase(), f.path, f.owner, f.channel ?? "-", String(f.ts), f.nonce, sha256Hex(f.body)].join("\n"));
}

export function signRequest(key: KeyFile, req: { method: string; path: string; owner: string; channel: string | null; body: string }, now = Math.floor(Date.now() / 1000), nonce = randomNonceHex()): string {
  return `v1 signer=${key.publicKey} ts=${now} nonce=${nonce} sig=${signDetached(key, requestAuthMessage({ ...req, ts: now, nonce }))}`;
}

export async function pullVoucher(api: string, provider: string, receiptKey: KeyFile, f: Fetch = fetch): Promise<VoucherFrame | null> {
  const path = "/v1/node/vouchers";
  const auth = signRequest(receiptKey, { method: "GET", path, owner: provider, channel: null, body: "" });
  const r = await f(`${api.replace(/\/+$/, "")}${path}?provider=${encodeURIComponent(provider)}`, { headers: { "x-cusp-auth": auth, accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (r.status === 404 || r.status === 204) return null;
  if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status}`);
  const j = (await r.json()) as Partial<VoucherFrame> & { voucher?: Partial<VoucherFrame> | null };
  const v = j.voucher === undefined ? j : j.voucher;
  if (!v || typeof v.channel !== "string" || typeof v.cumulative !== "string" || typeof v.signature !== "string" || typeof v.signer !== "string") return null;
  return { t: "voucher", channel: v.channel, cumulative: v.cumulative, expiresAt: String(v.expiresAt ?? "0"), signer: v.signer, signature: v.signature };
}
