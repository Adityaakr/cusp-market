/**
 * Receipt checks the buyer's browser runs on every answer (docs/spec.md section 4). Each check says what it
 * establishes; none of them shows that the named weights ran. That is what the tier's audits do (lib/cusp/tiers.ts).
 */
import {
  receiptV1Hash,
  requestHashV1,
  verifyCountersignature,
  verifyReceiptV1,
  type AssembledResponse,
  type Countersignature,
  type HashedRequest,
  type SignedReceiptV1,
} from "@cusp/sdk/receipt-v1";

import type { AnchorProof } from "./api-types";
import { receiptLeaf, verifyProof } from "./merkle";

export interface ReceiptCheck {
  key: string;
  label: string;
  /** null: not run, because the input it needs is missing. */
  ok: boolean | null;
  detail: string;
}

export interface ReceiptCheckInput {
  receipt: SignedReceiptV1;
  countersignature?: Countersignature | null;
  /** The request body the browser sent, after the gateway's defaults (the seed comes back in the receipt). */
  request?: HashedRequest | null;
  /** The assistant message as the browser assembled it from the stream. */
  response?: AssembledResponse | null;
  /** What the gateway said about this request: provider, model, manifest. */
  expect?: { provider?: string; model?: string; manifestRoot?: string; requestId?: string };
  /** Receipt keys registered on chain for the provider; checked only when known. */
  registeredSigners?: string[] | null;
  /** The hourly receipts anchor, once posted. */
  anchor?: AnchorProof | null;
}

const short = (s: string, n = 8) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);

export function checkReceipt(input: ReceiptCheckInput): { ok: boolean; checks: ReceiptCheck[]; receiptHash: string } {
  const r = input.receipt.receipt;
  const hash = receiptV1Hash(r);
  const base = verifyReceiptV1(input.receipt, {
    provider: input.expect?.provider,
    model: input.expect?.model,
    manifestRoot: input.expect?.manifestRoot,
    requestId: input.expect?.requestId,
    response: input.response ?? undefined,
  });
  const got = (name: string) => base.checks.find((c) => c.name === name);
  const checks: ReceiptCheck[] = [];

  checks.push({
    key: "signature",
    label: "Node signature",
    ok: got("signature")?.ok ?? false,
    detail: `Ed25519 by receipt key ${short(r.signer, 6)} over the canonical receipt.`,
  });

  if (input.registeredSigners) {
    const ok = input.registeredSigners.includes(r.signer);
    checks.push({ key: "registered", label: "Registered key", ok, detail: ok ? "The key is registered to this provider on chain." : "The key is not among the provider's registered receipt keys." });
  }

  const cs = input.countersignature;
  if (cs) {
    checks.push({ key: "countersignature", label: "Gateway countersignature", ok: verifyCountersignature(cs), detail: `Signed by the gateway key ${short(cs.signer, 6)}: what was billed for this request.` });
    checks.push({ key: "covers", label: "Countersignature covers this receipt", ok: cs.receiptHash === hash && cs.requestId === r.requestId, detail: `Receipt hash ${short(hash)}.` });
  } else {
    checks.push({ key: "countersignature", label: "Gateway countersignature", ok: null, detail: "No countersignature came with this answer." });
  }

  for (const [name, key, label] of [
    ["provider", "provider", "Provider matches the route"],
    ["model", "model", "Model matches the request"],
    ["manifest", "manifest", "Manifest matches the listing"],
    ["request id", "request-id", "Request id matches"],
  ] as const) {
    const c = got(name);
    if (c) checks.push({ key, label, ok: c.ok, detail: c.detail ? short(c.detail, 12) : "" });
  }

  if (input.request) {
    // The gateway fills in a seed and a max_tokens default when the buyer sets none; the receipt carries both.
    const ok = requestHashV1({ ...input.request, seed: input.request.seed ?? r.sampling.seed, max_tokens: input.request.max_tokens ?? r.sampling.max_tokens }) === r.requestHash;
    checks.push({ key: "request", label: "Request hash", ok, detail: ok ? "The node signed exactly what this browser sent." : "The signed request hash differs from what this browser sent." });
  } else {
    checks.push({ key: "request", label: "Request hash", ok: null, detail: "Needs the request body this browser sent." });
  }

  const resp = got("response");
  checks.push(
    resp
      ? { key: "response", label: "Response hash", ok: resp.ok, detail: resp.ok ? "The node signed exactly the answer that arrived here." : "The signed answer differs from the bytes that arrived." }
      : { key: "response", label: "Response hash", ok: null, detail: "Needs the answer as it arrived." },
  );

  checks.push({ key: "tokens", label: "Token counts are well formed", ok: got("token counts")?.ok ?? false, detail: `${r.promptTokens} in, ${r.completionTokens} out, ${r.cachedTokens} cached.` });

  if (input.anchor) {
    const leaf = receiptLeaf(hash);
    // The leaf comes from the receipt itself; a leaf the gateway sends (older gateways, fixtures) must agree with it.
    const ok = (input.anchor.leaf == null || leaf === input.anchor.leaf) && verifyProof(leaf, input.anchor.proof, input.anchor.root);
    checks.push({ key: "anchor", label: "Included in the hourly receipts root", ok, detail: `Epoch ${input.anchor.epoch}, root ${short(input.anchor.root)}, ${input.anchor.proof.length} proof steps.` });
  }

  return { ok: checks.every((c) => c.ok !== false), checks, receiptHash: hash };
}
