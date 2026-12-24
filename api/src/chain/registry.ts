/**
 * The provider registry on chain (docs/spec.md section 5, "Gateway checks on hello"; section 8): an outside provider's
 * status, receipt keys and prices come from its `Provider`, `ReceiptKey` and `Offer` accounts on the CUSP program.
 * The gateway reads them with `getProgramAccounts` (the whole registry from the cron, one authority when an unknown
 * provider says hello) into D1 `chain_providers`; the node connection reads that table. House providers keep coming
 * from HOUSE_PROVIDERS. Accounts are decoded here from the program's Borsh layouts, without Anchor.
 */
import { encodeBase58 } from "@cusp/sdk/base58";
import type { ProviderStatus } from "@cusp/sdk/node-protocol";

import { acceptedManifest, CATALOG } from "../catalog/models";
import { findProgramAddress, fromBase64, JsonRpc, pubkeyBytes } from "../payments/solana";

export const CUSP_V2_PROGRAM = "84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE";

// Anchor account discriminators (sdk/src/program/idl/cusp.json).
const DISC = {
  provider: Uint8Array.of(164, 180, 71, 17, 75, 216, 80, 195),
  receiptKey: Uint8Array.of(226, 151, 40, 13, 221, 247, 64, 237),
  offer: Uint8Array.of(215, 88, 60, 71, 170, 162, 73, 229),
};
const CHAIN_STATUS = ["registered", "probation", "active", "suspended", "exiting"] as const;
export type ChainStatus = (typeof CHAIN_STATUS)[number];

export interface ChainOffer {
  priceIn: string;
  priceOut: string;
  priceCached: string;
  version: number;
  manifestRoot: string;
}

export interface ChainProvider {
  provider: string;
  name: string;
  status: ChainStatus;
  stakeMicro: string;
  /** The mint of the provider's stake vault: the settlement mint or one the admin allowed (`allow_stake_mint`). */
  stakeMint?: string | null;
  signers: string[];
  offers: Record<string, ChainOffer>;
}

class Reader {
  private o = 8;
  private readonly v: DataView;
  constructor(private readonly b: Uint8Array) {
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  pubkey(): string {
    return encodeBase58(this.bytes(32));
  }
  bytes(n: number): Uint8Array {
    if (this.o + n > this.b.length) throw new Error("account data too short");
    const out = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  u8(): number {
    return this.bytes(1)[0]!;
  }
  u32(): number {
    const n = this.v.getUint32(this.o, true);
    this.o += 4;
    return n;
  }
  u64(): bigint {
    const n = this.v.getBigUint64(this.o, true);
    this.o += 8;
    return n;
  }
  str(): string {
    return new TextDecoder().decode(this.bytes(this.u32()));
  }
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function decodeProvider(data: Uint8Array): { authority: string; name: string; status: ChainStatus; statusAt: number; stakeMicro: string; stakeVault: string } {
  const r = new Reader(data);
  const authority = r.pubkey();
  const name = r.str();
  r.str(); // manifest_uri
  r.bytes(32); // manifest_hash
  const status = CHAIN_STATUS[r.u8()];
  if (!status) throw new Error("unknown provider status");
  r.bytes(32); // status_reason
  const statusAt = Number(r.u64()) * 1000;
  const stakeVault = r.pubkey();
  return { authority, name, status, statusAt, stakeMicro: r.u64().toString(), stakeVault };
}

export function decodeReceiptKey(data: Uint8Array): { provider: string; key: string } {
  const r = new Reader(data);
  return { provider: r.pubkey(), key: r.pubkey() };
}

export function decodeOffer(data: Uint8Array): { provider: string; manifestRoot: string; priceIn: bigint; priceOut: bigint; priceCached: bigint; quantization: string; version: number; active: boolean } {
  const r = new Reader(data);
  const provider = r.pubkey();
  const manifestRoot = hex(r.bytes(32));
  const priceIn = r.u64();
  const priceOut = r.u64();
  const priceCached = r.u64();
  r.u32(); // context_length
  r.u32(); // max_output
  const quantization = r.str();
  r.u32(); // flags
  const version = r.u32();
  const active = r.u8() === 1;
  return { provider, manifestRoot, priceIn, priceOut, priceCached, quantization, version, active };
}

export const providerAddress = (authority: string, programId = CUSP_V2_PROGRAM): string => findProgramAddress([new TextEncoder().encode("provider"), pubkeyBytes(authority)], programId)[0];

/**
 * What an offer is stored under: the catalogue model its manifest root belongs to, else the root itself (`root:<hex>`),
 * for a community model whose name only its node says.
 */
const rootKey = (root: string) => `root:${root}`;
const offerKey = (root: string): string => CATALOG.find((m) => acceptedManifest(m, root))?.id ?? rootKey(root);

/** A provider's offer for this very build of a model. A house offer names no build and covers the model. */
export function offerFor<T extends { manifestRoot?: string }>(offers: Record<string, T>, model: string, root: string): T | undefined {
  const named = offers[model];
  if (named && (!named.manifestRoot || named.manifestRoot === root)) return named;
  return offers[rootKey(root)];
}

/** The offers under the names buyers use; offers for builds no node of this provider has named are left out. */
export function namedOffers(offers: Record<string, ChainOffer>, models: { id: string; root: string }[]): Record<string, ChainOffer> {
  const out = Object.fromEntries(Object.entries(offers).filter(([k]) => !k.startsWith("root:")));
  for (const m of models) {
    const o = offers[rootKey(m.root)];
    if (o) out[m.id] = o;
  }
  return out;
}

async function accounts(rpc: JsonRpc, programId: string, disc: Uint8Array, authority?: string): Promise<Uint8Array[]> {
  const filters: unknown[] = [{ memcmp: { offset: 0, bytes: encodeBase58(disc) } }];
  if (authority) filters.push({ memcmp: { offset: 8, bytes: authority } });
  const rows = await rpc.call<{ pubkey: string; account: { data: [string, string] } }[]>("getProgramAccounts", [programId, { encoding: "base64", commitment: rpc.commitment, filters }]);
  return rows.map((x) => fromBase64(x.account.data[0]));
}

/** Read the registry (or one authority's part of it) from chain. Accounts that do not decode are skipped. */
export async function readRegistry(rpc: JsonRpc, programId: string, authority?: string): Promise<ChainProvider[]> {
  const [provs, keys, offers] = await Promise.all([accounts(rpc, programId, DISC.provider, authority), accounts(rpc, programId, DISC.receiptKey, authority), accounts(rpc, programId, DISC.offer, authority)]);
  const out = new Map<string, ChainProvider>();
  const vaults = new Map<string, string>();
  for (const d of provs) {
    try {
      const p = decodeProvider(d);
      out.set(p.authority, { provider: p.authority, name: p.name, status: p.status, stakeMicro: p.stakeMicro, stakeMint: null, signers: [], offers: {} });
      vaults.set(p.authority, p.stakeVault);
    } catch {
      /* not a provider account this layout knows */
    }
  }
  // A stake vault is an SPL token account: its mint is its first 32 bytes. Unknown when the read fails.
  const owners = [...vaults.keys()];
  for (let i = 0; i < owners.length; i += 100) {
    const batch = owners.slice(i, i + 100);
    try {
      const infos = await rpc.getMultipleAccounts(batch.map((o) => vaults.get(o)!));
      infos.forEach((a, k) => {
        if (a && a.data.length >= 32) out.get(batch[k]!)!.stakeMint = encodeBase58(a.data.subarray(0, 32));
      });
    } catch {
      /* the stake mint stays unknown */
    }
  }
  for (const d of keys) {
    try {
      const k = decodeReceiptKey(d);
      out.get(k.provider)?.signers.push(k.key);
    } catch {
      /* skip */
    }
  }
  for (const d of offers) {
    try {
      const o = decodeOffer(d);
      const model = offerKey(o.manifestRoot);
      const p = out.get(o.provider);
      if (!p || !o.active) continue;
      const prev = p.offers[model];
      if (!prev || o.version > prev.version) p.offers[model] = { priceIn: o.priceIn.toString(), priceOut: o.priceOut.toString(), priceCached: o.priceCached.toString(), version: o.version, manifestRoot: o.manifestRoot };
    } catch {
      /* skip */
    }
  }
  return [...out.values()];
}

/** Write what was read; a full sync also drops providers no longer on chain. */
export async function storeRegistry(db: D1Database, providers: ChainProvider[], full: boolean, now = Date.now()): Promise<number> {
  const stmts = providers.map((p) =>
    db
      .prepare("INSERT OR REPLACE INTO chain_providers (provider, name, status, stake_micro, stake_mint, signers, offers, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(p.provider, p.name, p.status, p.stakeMicro, p.stakeMint ?? null, JSON.stringify(p.signers), JSON.stringify(p.offers), now),
  );
  if (full) stmts.push(db.prepare("DELETE FROM chain_providers WHERE synced_at < ?").bind(now));
  if (stmts.length) await db.batch(stmts);
  return providers.length;
}

/**
 * How the gateway treats a provider registered on chain. A new registration routes on probation (spec section 10:
 * G = 0.5 and a daily spend cap until probation ends); suspended and exiting providers are not routed.
 */
export function gatewayStatus(s: ChainStatus): ProviderStatus {
  if (s === "active") return "active";
  if (s === "registered" || s === "probation") return "probation";
  return "suspended";
}

export async function chainProvider(db: D1Database, provider: string): Promise<ChainProvider | null> {
  const row = await db.prepare("SELECT provider, name, status, stake_micro, stake_mint, signers, offers FROM chain_providers WHERE provider = ?").bind(provider).first<{ provider: string; name: string; status: ChainStatus; stake_micro: string; stake_mint: string | null; signers: string; offers: string }>();
  if (!row) return null;
  return { provider: row.provider, name: row.name, status: row.status, stakeMicro: row.stake_micro, stakeMint: row.stake_mint, signers: JSON.parse(row.signers) as string[], offers: JSON.parse(row.offers) as Record<string, ChainOffer> };
}

export interface RegistryEnv {
  DB: D1Database;
  SOLANA_RPC_URL?: string;
  CUSP_PROGRAM_ID?: string;
}

/** Sync the whole registry (the cron), or one authority (an unknown provider's hello). Null without an RPC. */
export async function syncRegistry(env: RegistryEnv, authority?: string, rpc?: JsonRpc): Promise<number | null> {
  if (!env.SOLANA_RPC_URL && !rpc) return null;
  const r = rpc ?? new JsonRpc(env.SOLANA_RPC_URL!, { retries: 2 });
  const programId = env.CUSP_PROGRAM_ID ?? CUSP_V2_PROGRAM;
  // One account read first: a hello from a key with no Provider account costs no program-wide scan.
  if (authority && !(await r.getAccountInfo(findProgramAddress([new TextEncoder().encode("provider"), pubkeyBytes(authority)], programId)[0]))) return 0;
  return storeRegistry(env.DB, await readRegistry(r, programId, authority), !authority);
}

/**
 * The newest transaction that touched a provider's account, or null when there is none. Every instruction that changes
 * a provider, its receipt keys, stake or offers names that account, so an unchanged signature means nothing changed:
 * one cheap call instead of a program scan.
 */
export async function latestProviderTx(env: RegistryEnv, authority: string, rpc?: JsonRpc): Promise<string | null> {
  if (!env.SOLANA_RPC_URL && !rpc) return null;
  const r = rpc ?? new JsonRpc(env.SOLANA_RPC_URL!, { retries: 1 });
  const account = findProgramAddress([new TextEncoder().encode("provider"), pubkeyBytes(authority)], env.CUSP_PROGRAM_ID ?? CUSP_V2_PROGRAM)[0];
  const rows = await r.call<{ signature: string }[]>("getSignaturesForAddress", [account, { limit: 1, commitment: r.commitment }]);
  return rows[0]?.signature ?? null;
}

/**
 * How often a connected node's provider is looked up: often while someone is likely registering it (unregistered and
 * just connected), rarely otherwise. `POST /v1/providers/:provider/sync` covers the changes made with CUSP's own tools
 * at once; this catches the rest.
 */
export function chainWatchMs(status: ProviderStatus | undefined, connectedForMs: number): number {
  return status === "unregistered" && connectedForMs < 15 * 60_000 ? 20_000 : 60_000;
}
