/**
 * Co-signing a provider's registration (`cosign` frame). The program wants two signatures on `add_receipt_key`: the
 * provider wallet's, which may live only in the owner's browser, and this node's receipt key's, which never leaves this
 * machine. The dashboard builds the transaction, the gateway relays its message here, and the wallet signs last.
 *
 * The receipt key also signs receipts, so it must never sign bytes it does not understand. A message is signed only when
 * it is a legacy transaction paid for by this node's configured provider, needs no signer besides the provider and this
 * key, and contains nothing but this program's registration instructions, all acting for that provider.
 */
import { encodeBase58 } from "@cusp/sdk/base58";
import type { CosignedFrame, CosignFrame } from "@cusp/sdk/node-protocol";
import { COMPUTE_BUDGET_PROGRAM, CUSP_PROGRAM, MAX_TRANSACTION_BYTES, PROVIDER_INSTRUCTIONS } from "@cusp/sdk/provider-tx";
import { signDetached } from "@cusp/sdk/receipt-v1";

import type { KeyFile } from "./keys";

/** What a registration may contain. `register_model` only lists a build on chain, at the provider's own cost. Closing an offer or moving stake needs no receipt key, so it is never signed here. */
const ALLOWED = new Map((["register_provider", "add_receipt_key", "register_model", "upsert_offer"] as const).map((n) => [PROVIDER_INSTRUCTIONS[n] as string, n]));
interface Message {
  signers: string[];
  writable: (i: number) => boolean;
  keys: string[];
  instructions: { program: string; accounts: number[]; data: Uint8Array }[];
}

/** Parse a legacy message. Throws on a versioned, truncated or padded one. */
export function parseMessage(b: Uint8Array): Message {
  let at = 0;
  const bytes = (n: number) => {
    if (at + n > b.length) throw new Error("the message is truncated");
    at += n;
    return b.subarray(at - n, at);
  };
  const byte = () => bytes(1)[0]!;
  const len = () => {
    let v = 0;
    for (let shift = 0; shift < 21; shift += 7) {
      const x = byte();
      v |= (x & 0x7f) << shift;
      if (!(x & 0x80)) return v;
    }
    throw new Error("the message has a bad length");
  };
  if (!b.length || b[0]! & 0x80) throw new Error("not a legacy transaction message");
  const [nSigners, roSigned, roUnsigned] = [byte(), byte(), byte()];
  const keys = Array.from({ length: len() }, () => encodeBase58(bytes(32)));
  bytes(32); // recent blockhash
  const instructions = Array.from({ length: len() }, () => {
    const program = keys[byte()];
    const accounts = Array.from(bytes(len()));
    const data = bytes(len());
    if (!program || accounts.some((a) => a >= keys.length)) throw new Error("an instruction names an unknown account");
    return { program, accounts, data };
  });
  if (at !== b.length) throw new Error("the message has trailing bytes");
  if (nSigners > keys.length || roSigned >= nSigners || roUnsigned > keys.length - nSigners) throw new Error("the message header is malformed");
  return { signers: keys.slice(0, nSigners), writable: (i) => (i < nSigners ? i < nSigners - roSigned : i < keys.length - roUnsigned), keys, instructions };
}

/** Why this message must not be signed, or null when it is this node's own registration. */
export function refuse(message: Uint8Array, provider: string, receiptKey: string): string | null {
  if (message.length > MAX_TRANSACTION_BYTES) return "the message is larger than a transaction";
  let m: Message;
  try {
    m = parseMessage(message);
  } catch (e) {
    return (e as Error).message;
  }
  if (m.signers[0] !== provider) return `the fee payer is not this node's provider (${provider})`;
  if (m.signers.length !== 2 || m.signers[1] !== receiptKey || provider === receiptKey) return "the signers are not the provider and this node's receipt key";
  if (m.writable(1)) return "the receipt key must be read-only";
  let adds = 0;
  for (const ix of m.instructions) {
    if (ix.program === COMPUTE_BUDGET_PROGRAM && !ix.accounts.length) continue;
    if (ix.program !== CUSP_PROGRAM) return `an instruction calls another program (${ix.program})`;
    const name = ALLOWED.get(Buffer.from(ix.data.subarray(0, 8)).toString("hex"));
    if (!name) return "an instruction is not part of a registration";
    if (ix.accounts[0] !== 0) return `${name} acts for another provider`;
    if (name === "add_receipt_key") {
      if (ix.accounts[1] !== 1) return "add_receipt_key names another key";
      adds++;
    } else if (ix.accounts.includes(1)) return `${name} must not use the receipt key`;
  }
  return adds === 1 ? null : "the transaction does not add this node's receipt key exactly once";
}

export function cosign(f: CosignFrame, provider: string, key: KeyFile): CosignedFrame {
  const id = String(f.id);
  if (typeof f.message !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(f.message)) return { t: "cosigned", id, signature: null, error: "the message is not base64" };
  const message = new Uint8Array(Buffer.from(f.message, "base64"));
  const error = refuse(message, provider, key.publicKey);
  return error ? { t: "cosigned", id, signature: null, error } : { t: "cosigned", id, signature: signDetached(key, message) };
}
