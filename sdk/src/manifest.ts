import { sha256 } from "@noble/hashes/sha256";
import { PublicKey } from "@solana/web3.js";

import { MAX_RECEIPT_SIGNERS } from "./constants";
import { bytesToHex } from "./crypto";
import { canonicalJson } from "./receipt";

/**
 * A provider's off-chain manifest. The chain stores only its hash (`Provider.manifest_hash`) and the receipt keys;
 * endpoints live here, so a provider can move or add nodes without a protocol change and the program never holds a
 * URL. A gateway routes to a provider only when it holds a manifest whose hash matches the chain and whose receipt
 * keys are all registered on chain.
 */
export interface ProviderManifest {
  version: 1;
  /** The provider's authority (base58): the key that registered it. */
  provider: string;
  name: string;
  /** OpenAI-compatible base URLs of the provider's serving nodes, in order of preference. */
  endpoints: string[];
  /** Base58 receipt keys, one per node; the same set is registered on chain. */
  receiptSigners: string[];
  /** Base58 key that signs the provider's statements. */
  statementSigner: string;
}

/** sha256 of the manifest's canonical JSON (keys sorted, no whitespace): the 32 bytes registered on chain. */
export function manifestHash(m: ProviderManifest): Uint8Array {
  return sha256(new TextEncoder().encode(canonicalJson(m)));
}

export function manifestHashHex(m: ProviderManifest): string {
  return bytesToHex(manifestHash(m));
}

export function buildManifest(input: { provider: PublicKey; name: string; endpoints: string[]; receiptSigners: PublicKey[]; statementSigner: PublicKey }): ProviderManifest {
  if (input.receiptSigners.length === 0 || input.receiptSigners.length > MAX_RECEIPT_SIGNERS) throw new Error(`between 1 and ${MAX_RECEIPT_SIGNERS} receipt signers`);
  if (input.endpoints.length === 0) throw new Error("at least one endpoint");
  return {
    version: 1,
    provider: input.provider.toBase58(),
    name: input.name,
    endpoints: input.endpoints.map((e) => e.replace(/\/$/, "")),
    receiptSigners: input.receiptSigners.map((k) => k.toBase58()),
    statementSigner: input.statementSigner.toBase58(),
  };
}

export interface ManifestCheck {
  ok: boolean;
  reason?: string;
}

/** Check a manifest against the provider's on-chain record (`ProviderView`). */
export function checkManifest(m: ProviderManifest, onChain: { authority: PublicKey; manifestHash: string; receiptSigners: PublicKey[]; statementSigner: PublicKey }): ManifestCheck {
  if (m.version !== 1) return { ok: false, reason: `unknown manifest version ${m.version}` };
  if (m.provider !== onChain.authority.toBase58()) return { ok: false, reason: "manifest is for another provider" };
  if (manifestHashHex(m) !== onChain.manifestHash) return { ok: false, reason: "manifest hash does not match the chain" };
  const registered = new Set(onChain.receiptSigners.map((k) => k.toBase58()));
  const stray = m.receiptSigners.find((k) => !registered.has(k));
  if (stray) return { ok: false, reason: `receipt signer ${stray} is not registered on chain` };
  if (m.statementSigner !== onChain.statementSigner.toBase58()) return { ok: false, reason: "statement signer differs from the chain" };
  if (!m.endpoints.length) return { ok: false, reason: "no endpoints" };
  return { ok: true };
}
