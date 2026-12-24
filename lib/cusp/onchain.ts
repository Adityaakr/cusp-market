/**
 * What Solana itself holds behind a receipt, read by this browser from a public RPC and not from the CUSP gateway:
 * the hour's receipts root, the provider a signing key is registered to, and the stake in a provider's vault. The
 * gateway cannot fake these reads, which is the point of making them here.
 */
import { encodeBase58 } from "@cusp/sdk/base58";
import { hexOfBytes, receiptKeyAccount, receiptsAnchorAccount, stakeVault } from "@cusp/sdk/provider-tx";

const RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.devnet.solana.com";

/** Raw account data in the order asked, null for an account that does not exist. Throws when the RPC gives no answer. */
export async function readAccounts(addresses: string[], signal?: AbortSignal, rpcUrl = RPC_URL): Promise<(Uint8Array | null)[]> {
  if (!addresses.length) return [];
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [addresses, { encoding: "base64", commitment: "confirmed" }] }),
    signal,
  });
  if (!res.ok) throw new Error(`Solana RPC answered ${res.status}`);
  const body = (await res.json()) as { result?: { value: ({ data: [string, string] } | null)[] } };
  if (body.result?.value?.length !== addresses.length) throw new Error("Solana RPC gave no result");
  return body.result.value.map((a) => (a ? Uint8Array.from(atob(a.data[0]), (c) => c.charCodeAt(0)) : null));
}

/** EpochAnchor: 8-byte discriminator, kind u8, epoch u64, root [32]. */
export const anchorRoot = (data: Uint8Array | null): string | null => (data && data.length >= 49 ? hexOfBytes(data.subarray(17, 49)) : null);
/** ReceiptKey: 8-byte discriminator, provider authority [32]. */
export const keyProvider = (data: Uint8Array | null): string | null => (data && data.length >= 40 ? encodeBase58(data.subarray(8, 40)) : null);
/** SPL token account: mint [32], owner [32], amount u64. */
export const vaultMicro = (data: Uint8Array | null): bigint | null =>
  data && data.length >= 72 ? new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true) : null;

export interface OnchainEvidence {
  /** The root Solana holds for the receipt's hour; null when none is posted. */
  root: string | null;
  /** The provider the signing key is registered to; null when it is not registered. */
  keyProvider: string | null;
}

export async function readEvidence(o: { signer: string; epoch: number | null }, signal?: AbortSignal): Promise<OnchainEvidence> {
  const [key, anchor] = await readAccounts([receiptKeyAccount(o.signer), ...(o.epoch === null ? [] : [receiptsAnchorAccount(o.epoch)])], signal);
  return { root: anchorRoot(anchor ?? null), keyProvider: keyProvider(key ?? null) };
}

/** USDC (micro) in each provider's stake vault; null for a provider that never staked. */
export async function readStakes(providers: string[], signal?: AbortSignal): Promise<(bigint | null)[]> {
  return (await readAccounts(providers.map((p) => stakeVault(p)), signal)).map(vaultMicro);
}
