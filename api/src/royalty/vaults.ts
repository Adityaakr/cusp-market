/**
 * Daily funding of model developers' vaults (docs/spec.md sections 3, 7 and 8; roadmap C1). Buyers pay the model
 * developer share on top of the provider's price on every request; once a day this job moves it on chain:
 *
 * 1. For the UTC day that has ended, each model build's share is `ceil(provider_micro × (dev_share_bps + royalty) /
 *    10000)` per billed request, the same rounding the buyer was charged with (pricing.ts `splitCost`). `dev_share_bps`
 *    is read from the program's `Config`; the royalty is what the request was billed with (its stored offer terms).
 *    The verifier's own buyer accounts (VERIFIER_ACCOUNTS) and a provider buying from itself accrue nothing, and a
 *    request the verifier credited counts at its corrected provider amount.
 * 2. The leaves `"cusp.usage.v1" ‖ manifest_root ‖ epoch u64 ‖ amount u64` (sdk/src/program/merkle.ts) give the day's
 *    usage root, anchored with `anchor_epoch` (kind Usage) and the sha256 of the published leaf file
 *    (`/v1/anchors/usage/{epoch}.json`).
 * 3. `fund_dev_vaults` moves exactly each leaf's amount from the operator's USDC account into the model's `DevVault`.
 *
 * Signed by the program's operator (OPERATOR_KEY), like the hourly receipts anchors. Idempotent: the day's leaf file
 * is stored before anything is sent, so a retry reuses the same root; an anchor already on chain is reused only if it
 * has the same root; and the program funds a vault at most once per epoch, so a vault already funded is recorded,
 * never paid twice. Builds without a `DevVault` on chain and requests without a manifest are left out.
 */
import { sha256 } from "@noble/hashes/sha256";
import { encodeBase58 } from "@cusp/sdk/base58";
import { canonicalJson } from "@cusp/sdk/canonical";

import type { Env } from "../env";
import { hexSeed } from "../env";
import { anchorEpochIx, anchorPda, anchoredRoot, CUSP_V2_PROGRAM } from "../anchor/receipts";
import { associatedTokenAddress, buildTransaction, concat, findProgramAddress, JsonRpc, keySigner, MAX_TX_BYTES, TOKEN_PROGRAM, u32le, u64le, type Instruction, type SolanaRpc, type TxSigner } from "../payments/solana";

export const KIND_USAGE = 1;
/** `fund_dev_vaults` discriminator (sdk/src/program/idl/cusp.json; a test keeps them equal). */
export const FUND_DEV_VAULTS_DISCRIMINATOR = Uint8Array.of(183, 166, 136, 194, 172, 176, 255, 50);
export const DISC = {
  config: Uint8Array.of(155, 12, 170, 224, 30, 250, 204, 130),
  devVault: Uint8Array.of(45, 191, 51, 163, 222, 84, 38, 127),
  modelEntry: Uint8Array.of(228, 114, 117, 74, 56, 213, 140, 106),
};
export const DAY_MS = 86_400_000;
/** Wait this long past UTC midnight, so requests that started before it have finished and been recorded. */
export const SETTLE_DELAY_MS = 30 * 60_000;
/** How far back a missed day is still funded. */
const LOOKBACK_DAYS = 7;
/** Entries per `fund_dev_vaults` transaction (two accounts each); a test keeps a full one under the size limit. */
export const PER_TX = 8;
const BPS = 10_000n;
export const USAGE_FILE_SCHEMA = "cusp.usage/1";

const enc = new TextEncoder();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/* ---------- accounting ---------- */

/** One billed request, as the day's accounting reads it. */
export interface ShareRow {
  account: string;
  provider: string | null;
  manifestRoot: string;
  providerMicro: bigint;
  /** The royalty the request was billed with, in bps (its stored offer terms). */
  royaltyBps: number;
  /** Provider micro-USDC the verifier took back from this request (a recount), if any. */
  creditedProviderMicro?: bigint;
}

/** The developer share of one request: the provider amount after any credit, times the share, rounded up. */
export function developerShare(providerMicro: bigint, bps: number, creditedProviderMicro = 0n): bigint {
  const p = providerMicro - (creditedProviderMicro > providerMicro ? providerMicro : creditedProviderMicro < 0n ? 0n : creditedProviderMicro);
  if (p <= 0n || bps <= 0) return 0n;
  return ceilDiv(p * BigInt(bps), BPS);
}

export interface UsageEntry {
  manifestRoot: string;
  amountMicro: bigint;
  requests: number;
}

export interface UsageDay {
  epoch: number;
  devShareBps: number;
  entries: UsageEntry[];
  totalMicro: bigint;
  /** Shares of builds with no developer vault on chain: owed, not payable. */
  unregistered: UsageEntry[];
  /** Requests left out: the verifier's or a provider's own. */
  excluded: number;
}

export function usageDay(rows: ShareRow[], epoch: number, devShareBps: number, opts: { exclude?: Set<string>; registered?: (manifestRoot: string) => boolean } = {}): UsageDay {
  const per = new Map<string, UsageEntry>();
  let excluded = 0;
  for (const r of rows) {
    if (opts.exclude?.has(r.account) || (r.provider !== null && r.account === r.provider)) {
      excluded++;
      continue;
    }
    const share = developerShare(r.providerMicro, devShareBps + r.royaltyBps, r.creditedProviderMicro);
    if (share === 0n) continue;
    const e = per.get(r.manifestRoot) ?? { manifestRoot: r.manifestRoot, amountMicro: 0n, requests: 0 };
    e.amountMicro += share;
    e.requests++;
    per.set(r.manifestRoot, e);
  }
  const all = [...per.values()].sort((a, b) => (a.manifestRoot < b.manifestRoot ? -1 : a.manifestRoot > b.manifestRoot ? 1 : 0));
  const registered = opts.registered ?? (() => true);
  const entries = all.filter((e) => registered(e.manifestRoot));
  return { epoch, devShareBps, entries, totalMicro: entries.reduce((a, e) => a + e.amountMicro, 0n), unregistered: all.filter((e) => !registered(e.manifestRoot)), excluded };
}

/* ---------- usage tree (program v2 rules: leaves sha256(0x00 ‖ bytes), nodes sha256(0x01 ‖ min ‖ max)) ---------- */

export const usageLeafBytes = (manifestRoot: string, epoch: number, amountMicro: bigint) => concat(enc.encode("cusp.usage.v1"), unhex(manifestRoot), u64le(BigInt(epoch)), u64le(amountMicro));

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}
const leafHash = (bytes: Uint8Array) => sha256(concat(Uint8Array.of(0), bytes));
const nodeHash = (a: Uint8Array, b: Uint8Array) => (compare(a, b) <= 0 ? sha256(concat(Uint8Array.of(1), a, b)) : sha256(concat(Uint8Array.of(1), b, a)));

function levels(leaves: Uint8Array[]): Uint8Array[][] {
  const out = [leaves.map(leafHash).sort(compare).filter((h, i, a) => i === 0 || compare(h, a[i - 1]!) !== 0)];
  while (out[out.length - 1]!.length > 1) {
    const cur = out[out.length - 1]!;
    const next: Uint8Array[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? nodeHash(cur[i]!, cur[i + 1]!) : cur[i]!);
    out.push(next);
  }
  return out;
}

const leavesOf = (epoch: number, entries: UsageEntry[]) => entries.map((e) => usageLeafBytes(e.manifestRoot, epoch, e.amountMicro));

export function usageRoot(epoch: number, entries: UsageEntry[]): string {
  if (!entries.length) throw new Error("a usage root needs at least one entry");
  const l = levels(leavesOf(epoch, entries));
  return hex(l[l.length - 1]![0]!);
}

export function usageProof(epoch: number, entries: UsageEntry[], manifestRoot: string): string[] | null {
  const e = entries.find((x) => x.manifestRoot === manifestRoot);
  if (!e) return null;
  const l = levels(leavesOf(epoch, entries));
  let idx = l[0]!.findIndex((h) => compare(h, leafHash(usageLeafBytes(e.manifestRoot, epoch, e.amountMicro))) === 0);
  const proof: string[] = [];
  for (let k = 0; k < l.length - 1; k++) {
    if ((idx ^ 1) < l[k]!.length) proof.push(hex(l[k]![idx ^ 1]!));
    idx >>= 1;
  }
  return proof;
}

/** The usage report of a day: root, total and each entry with its leaf bytes, hash and proof (verifier/src/api/contract.ts). */
export function usageReport(day: Pick<UsageDay, "epoch" | "entries">): { epoch: number; root: string; totalMicro: string; entries: { manifestRoot: string; amountMicro: string; requests: number; bytes: string; hash: string; proof: string[] }[] } {
  const r = usageRoot(day.epoch, day.entries);
  const entries = day.entries.map((e) => {
    const bytes = usageLeafBytes(e.manifestRoot, day.epoch, e.amountMicro);
    return { manifestRoot: e.manifestRoot, amountMicro: e.amountMicro.toString(), requests: e.requests, bytes: hex(bytes), hash: hex(leafHash(bytes)), proof: usageProof(day.epoch, day.entries, e.manifestRoot)! };
  });
  return { epoch: day.epoch, root: r, totalMicro: day.entries.reduce((a, e) => a + e.amountMicro, 0n).toString(), entries };
}

/**
 * The published leaf file: canonical JSON of the usage report with entries in leaf-hash order, byte for byte what the
 * verifier's `fund-dev-vaults` publishes (verifier/src/chain/fund.ts `usageLeafFile`), so the anchor's `leaves_hash`
 * is the same whichever of the two posted it, and anyone can check it.
 */
export function usageLeafFile(day: Pick<UsageDay, "epoch" | "entries">): string {
  const u = usageReport(day);
  const entries = [...u.entries].sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
  return canonicalJson({ schema: USAGE_FILE_SCHEMA, epoch: u.epoch, root: u.root, totalMicro: u.totalMicro, entries });
}

/** The entries of a stored leaf file, in manifest order (the order they are funded in). */
export function parseUsageLeafFile(text: string): { epoch: number; entries: UsageEntry[]; totalMicro: bigint } {
  const j = JSON.parse(text) as { epoch: number; totalMicro: string; entries: { manifestRoot: string; amountMicro: string; requests: number }[] };
  const entries = j.entries.map((e) => ({ manifestRoot: e.manifestRoot, amountMicro: BigInt(e.amountMicro), requests: e.requests })).sort((a, b) => (a.manifestRoot < b.manifestRoot ? -1 : a.manifestRoot > b.manifestRoot ? 1 : 0));
  return { epoch: j.epoch, totalMicro: BigInt(j.totalMicro), entries };
}

/* ---------- accounts (program v2 Borsh layouts, after the 8-byte discriminator) ---------- */

class Reader {
  o = 8;
  private readonly v: DataView;
  constructor(private readonly b: Uint8Array) {
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  bytes(n: number): Uint8Array {
    if (this.o + n > this.b.length) throw new Error("account data too short");
    const out = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  pubkey = () => encodeBase58(this.bytes(32));
  u8 = () => this.bytes(1)[0]!;
  u16 = () => (this.bytes(2), this.v.getUint16(this.o - 2, true));
  u32 = () => (this.bytes(4), this.v.getUint32(this.o - 4, true));
  u64 = () => (this.bytes(8), this.v.getBigUint64(this.o - 8, true));
  i64 = () => (this.bytes(8), Number(this.v.getBigInt64(this.o - 8, true)));
  str = () => new TextDecoder().decode(this.bytes(this.u32()));
}

const hasDisc = (data: Uint8Array, d: Uint8Array) => data.length >= 8 && d.every((x, i) => data[i] === x);

export interface ChainConfig {
  operator: string;
  usdcMint: string;
  feeBps: number;
  devShareBps: number;
  maxRoyaltyBps: number;
  paused: boolean;
}

export function decodeConfig(data: Uint8Array): ChainConfig {
  if (!hasDisc(data, DISC.config)) throw new Error("not a Config account");
  const r = new Reader(data);
  r.pubkey(); // admin
  r.pubkey(); // pending admin
  const operator = r.pubkey();
  for (let i = 0; i < 5; i++) r.pubkey(); // three attestors, claim verifier, pauser
  const usdcMint = r.pubkey();
  const feeBps = r.u16();
  const devShareBps = r.u16();
  const maxRoyaltyBps = r.u16();
  r.u64(); // min stake
  r.i64(); // unbonding
  r.i64(); // claim window
  r.i64(); // unclaimed sweep
  return { operator, usdcMint, feeBps, devShareBps, maxRoyaltyBps, paused: r.u8() !== 0 };
}

export interface ChainDevVault {
  manifestRoot: string;
  vault: string;
  accruedMicro: bigint;
  withdrawnMicro: bigint;
  sweptMicro: bigint;
  lastFundedEpoch: number;
}

export function decodeDevVault(data: Uint8Array): ChainDevVault {
  if (!hasDisc(data, DISC.devVault)) throw new Error("not a DevVault account");
  const r = new Reader(data);
  const manifestRoot = hex(r.bytes(32));
  const vault = r.pubkey();
  const accruedMicro = r.u64();
  const withdrawnMicro = r.u64();
  const sweptMicro = r.u64();
  r.u64(); // aged
  r.i64(); // bucket length
  r.bytes(13 * 16); // accrual ring
  return { manifestRoot, vault, accruedMicro, withdrawnMicro, sweptMicro, lastFundedEpoch: Number(r.u64()) };
}

export const CLAIM_STATES = ["unclaimed", "pending", "challenged", "claimed"] as const;

export interface ChainModel {
  manifestRoot: string;
  slug: string;
  hfRepo: string;
  quantization: string;
  claim: (typeof CLAIM_STATES)[number];
  payout: string | null;
  royaltyBps: number;
}

export function decodeModelEntry(data: Uint8Array): ChainModel {
  if (!hasDisc(data, DISC.modelEntry)) throw new Error("not a ModelEntry account");
  const r = new Reader(data);
  const manifestRoot = hex(r.bytes(32));
  const slug = r.str();
  const hfRepo = r.str();
  r.bytes(20 + 32 + 1); // hf commit, weights root, licence class
  const quantization = r.str();
  r.bytes(32); // base manifest
  const claim = CLAIM_STATES[r.u8()] ?? "unclaimed";
  const payout = r.pubkey();
  const royaltyBps = r.u16();
  return { manifestRoot, slug, hfRepo, quantization, claim, payout: claim === "unclaimed" ? null : payout, royaltyBps };
}

/* ---------- instructions ---------- */

export const configPda = (programId = CUSP_V2_PROGRAM) => findProgramAddress([enc.encode("config")], programId)[0];
export const devVaultPda = (root: string, programId = CUSP_V2_PROGRAM) => findProgramAddress([enc.encode("devvault"), unhex(root)], programId)[0];
export const devVaultUsdcPda = (root: string, programId = CUSP_V2_PROGRAM) => findProgramAddress([enc.encode("devvault_usdc"), unhex(root)], programId)[0];
export const modelPda = (root: string, programId = CUSP_V2_PROGRAM) => findProgramAddress([enc.encode("model"), unhex(root)], programId)[0];

export function fundDevVaultsIx(o: { operator: string; usdcMint: string; source: string; epoch: number; entries: { manifestRoot: string; amountMicro: bigint }[] }, programId = CUSP_V2_PROGRAM): Instruction {
  const total = o.entries.reduce((a, e) => a + e.amountMicro, 0n);
  const data = concat(FUND_DEV_VAULTS_DISCRIMINATOR, u64le(BigInt(o.epoch)), u64le(total), u32le(o.entries.length), ...o.entries.flatMap((e) => [unhex(e.manifestRoot), u64le(e.amountMicro)]));
  return {
    programId,
    keys: [
      { pubkey: o.operator, isSigner: true, isWritable: false },
      { pubkey: configPda(programId), isSigner: false, isWritable: false },
      { pubkey: anchorPda(KIND_USAGE, o.epoch, programId), isSigner: false, isWritable: true },
      { pubkey: o.source, isSigner: false, isWritable: true },
      { pubkey: o.usdcMint, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      ...o.entries.flatMap((e) => [
        { pubkey: devVaultPda(e.manifestRoot, programId), isSigner: false, isWritable: true },
        { pubkey: devVaultUsdcPda(e.manifestRoot, programId), isSigner: false, isWritable: true },
      ]),
    ],
    data,
  };
}

/* ---------- the daily job ---------- */

export interface FundDeps {
  db: D1Database;
  rpc: (SolanaRpc & { getTokenBalance?(account: string): Promise<bigint | null> }) | null;
  operator: TxSigner | null;
  baseUrl: string;
  /** VERIFIER_ACCOUNTS: buyer accounts whose spend is not independent. */
  exclude: Set<string>;
  programId?: string;
  now?: number;
}

export interface FundResult {
  epoch: number;
  entries: number;
  totalMicro: string;
  root: string | null;
  anchor: string | null;
  funded: { signature: string; entries: number; amountMicro: string }[];
  error?: string;
}

/** Read the billed rows of one UTC day, with any verifier credit, for `usageDay`. */
export async function dayRows(db: D1Database, epoch: number): Promise<ShareRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, account, provider, manifest_root, provider_micro, offer FROM requests
        WHERE status = 'ok' AND CAST(billed_micro AS INTEGER) > 0 AND manifest_root IS NOT NULL AND created_at >= ? AND created_at < ?`,
    )
    .bind(epoch * DAY_MS, (epoch + 1) * DAY_MS)
    .all<{ id: string; account: string; provider: string | null; manifest_root: string; provider_micro: string; offer: string | null }>();
  // Recounts the gateway applied (one per request: verifier/routes.ts), at the provider amount they took back.
  const { results: credits } = await db
    .prepare(
      `SELECT json_extract(v.body, '$.requestId') AS request_id, json_extract(v.body, '$.providerMicro') AS provider_micro FROM verifier_reports v
        WHERE v.kind = 'credit' AND EXISTS (SELECT 1 FROM verifier_reports a WHERE a.id = 'credit-applied:' || json_extract(v.body, '$.requestId'))
          AND EXISTS (SELECT 1 FROM requests r WHERE r.id = json_extract(v.body, '$.requestId') AND r.created_at >= ? AND r.created_at < ?)
        ORDER BY v.received_at`,
    )
    .bind(epoch * DAY_MS, (epoch + 1) * DAY_MS)
    .all<{ request_id: string; provider_micro: string | number | null }>();
  const credited = new Map<string, bigint>();
  for (const c of credits) {
    if (credited.has(c.request_id)) continue;
    const v = /^\d+$/.test(String(c.provider_micro ?? "")) ? BigInt(String(c.provider_micro)) : 0n;
    credited.set(c.request_id, v);
  }
  return results.map((r) => {
    let royaltyBps = 0;
    try {
      const o = r.offer ? (JSON.parse(r.offer) as { royaltyBps?: unknown }) : {};
      royaltyBps = typeof o.royaltyBps === "number" && Number.isInteger(o.royaltyBps) && o.royaltyBps > 0 ? o.royaltyBps : 0;
    } catch {
      royaltyBps = 0;
    }
    return { account: r.account, provider: r.provider, manifestRoot: r.manifest_root.toLowerCase(), providerMicro: BigInt(r.provider_micro || "0"), royaltyBps, creditedProviderMicro: credited.get(r.id) };
  });
}

async function readConfig(rpc: SolanaRpc, programId: string): Promise<ChainConfig> {
  const info = await rpc.getAccountInfo(configPda(programId));
  if (!info) throw new Error("program config not found on this cluster");
  return decodeConfig(info.data);
}

/** Fund the days that have ended and are not yet complete, oldest first; at most one day per run. */
export async function fundDevVaults(d: FundDeps): Promise<FundResult[]> {
  const now = d.now ?? Date.now();
  const last = Math.floor((now - SETTLE_DELAY_MS) / DAY_MS) - 1;
  const first = last - LOOKBACK_DAYS + 1;
  // Days with billed usage on a known build, except those whose anchor is posted and every entry funded.
  const { results } = await d.db
    .prepare(
      `SELECT DISTINCT CAST(created_at / ${DAY_MS} AS INTEGER) AS epoch FROM requests
        WHERE status = 'ok' AND CAST(billed_micro AS INTEGER) > 0 AND manifest_root IS NOT NULL AND created_at >= ? AND created_at < ?
          AND CAST(created_at / ${DAY_MS} AS INTEGER) NOT IN (
            SELECT a.epoch FROM anchors a WHERE a.kind = 'usage' AND a.signature IS NOT NULL
              AND a.count = (SELECT COUNT(*) FROM dev_fundings f WHERE f.epoch = a.epoch AND f.signature IS NOT NULL))
        ORDER BY epoch LIMIT 1`,
    )
    .bind(first * DAY_MS, (last + 1) * DAY_MS)
    .all<{ epoch: number }>();
  const out: FundResult[] = [];
  for (const { epoch } of results) out.push(await fundDay(d, epoch, now));
  return out;
}

export async function fundDay(d: FundDeps, epoch: number, now: number): Promise<FundResult> {
  const programId = d.programId ?? CUSP_V2_PROGRAM;
  const base: FundResult = { epoch, entries: 0, totalMicro: "0", root: null, anchor: null, funded: [] };
  try {
    // 1. The day's leaves: the stored file if there is one (a retry keeps its root), else computed now.
    let row = await d.db.prepare("SELECT root, count, leaves, signature FROM anchors WHERE kind = 'usage' AND epoch = ?").bind(epoch).first<{ root: string | null; count: number; leaves: string; signature: string | null }>();
    if (!row) {
      if (!d.rpc) return { ...base, error: "no RPC: cannot read the developer share from chain" };
      const config = await readConfig(d.rpc, programId);
      const rows = await dayRows(d.db, epoch);
      const roots = [...new Set(rows.map((r) => r.manifestRoot))];
      const vaults = await d.rpc.getMultipleAccounts(roots.map((r) => devVaultPda(r, programId)));
      const registered = new Set(roots.filter((_, i) => vaults[i] && hasDisc(vaults[i]!.data, DISC.devVault)));
      const day = usageDay(rows, epoch, config.devShareBps, { exclude: d.exclude, registered: (r) => registered.has(r) });
      const root = day.entries.length ? usageRoot(epoch, day.entries) : null;
      const file = root ? usageLeafFile(day) : canonicalJson({ schema: USAGE_FILE_SCHEMA, epoch, root: "", totalMicro: "0", entries: [] });
      const uri = `${d.baseUrl.replace(/\/+$/, "")}/v1/anchors/usage/${epoch}.json`;
      // A day with nothing payable is recorded as done ('none'), so it is not computed again.
      await d.db
        .prepare("INSERT OR IGNORE INTO anchors (kind, epoch, root, count, uri, leaves_hash, leaves, signature, posted_at) VALUES ('usage', ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(epoch, root, day.entries.length, uri, hex(sha256(enc.encode(file))), file, root ? null : "none", now)
        .run();
      row = await d.db.prepare("SELECT root, count, leaves, signature FROM anchors WHERE kind = 'usage' AND epoch = ?").bind(epoch).first();
      if (!row) throw new Error("usage anchor row not stored");
    }
    const day = parseUsageLeafFile(row.leaves);
    const result: FundResult = { ...base, entries: day.entries.length, totalMicro: day.totalMicro.toString(), root: row.root };
    if (!row.root || !day.entries.length) return { ...result, anchor: row.signature };
    if (!d.rpc || !d.operator) return { ...result, error: "no operator key or RPC: recorded, not posted" };
    const config = await readConfig(d.rpc, programId);
    if (config.paused) return { ...result, error: "the program is paused" };
    if (config.operator !== d.operator.publicKey) return { ...result, error: `OPERATOR_KEY is ${d.operator.publicKey}, the program's operator is ${config.operator}` };

    // 2. The usage root on chain.
    let anchor = row.signature;
    if (!anchor) {
      const existing = await d.rpc.getAccountInfo(anchorPda(KIND_USAGE, epoch, programId));
      if (existing) {
        if (anchoredRoot(existing.data) !== row.root) throw new Error(`usage day ${epoch} is anchored on chain with another root`);
        anchor = "on-chain";
      } else {
        const meta = await d.db.prepare("SELECT uri, leaves_hash FROM anchors WHERE kind = 'usage' AND epoch = ?").bind(epoch).first<{ uri: string; leaves_hash: string }>();
        const ix = anchorEpochIx(d.operator.publicKey, { kind: KIND_USAGE, epoch, root: row.root, leavesHash: meta!.leaves_hash, uri: meta!.uri, count: day.entries.length }, programId);
        anchor = await send(d.rpc, d.operator, [ix]);
      }
      await d.db.prepare("UPDATE anchors SET signature = ?, posted_at = ? WHERE kind = 'usage' AND epoch = ?").bind(anchor, Date.now(), epoch).run();
    }
    result.anchor = anchor;

    // 3. Each vault not yet funded for this day.
    const { results: done } = await d.db.prepare("SELECT manifest_root FROM dev_fundings WHERE epoch = ? AND signature IS NOT NULL").bind(epoch).all<{ manifest_root: string }>();
    const doneSet = new Set(done.map((r) => r.manifest_root));
    const todo = day.entries.filter((e) => !doneSet.has(e.manifestRoot));
    const infos = await d.rpc.getMultipleAccounts(todo.map((e) => devVaultPda(e.manifestRoot, programId)));
    const pay: UsageEntry[] = [];
    for (const [i, e] of todo.entries()) {
      const info = infos[i];
      if (!info) throw new Error(`no developer vault on chain for ${e.manifestRoot}`);
      // Funded already (a lost confirmation): record it, never pay twice.
      if (decodeDevVault(info.data).lastFundedEpoch >= epoch) await recordFunding(d.db, epoch, e, "on-chain");
      else pay.push(e);
    }
    const source = associatedTokenAddress(config.usdcMint, d.operator.publicKey);
    const need = pay.reduce((a, e) => a + e.amountMicro, 0n);
    if (need > 0n && d.rpc.getTokenBalance) {
      const have = await d.rpc.getTokenBalance(source);
      if (have === null || have < need) return { ...result, error: `operator USDC account holds ${have ?? 0} micro-USDC, ${need} needed` };
    }
    for (let i = 0; i < pay.length; i += PER_TX) {
      const chunk = pay.slice(i, i + PER_TX);
      const sig = await send(d.rpc, d.operator, [fundDevVaultsIx({ operator: d.operator.publicKey, usdcMint: config.usdcMint, source, epoch, entries: chunk }, programId)]);
      for (const e of chunk) await recordFunding(d.db, epoch, e, sig);
      result.funded.push({ signature: sig, entries: chunk.length, amountMicro: chunk.reduce((a, e) => a + e.amountMicro, 0n).toString() });
    }
    return result;
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}

async function send(rpc: SolanaRpc, signer: TxSigner, ixs: Instruction[]): Promise<string> {
  const { blockhash } = await rpc.getLatestBlockhash();
  const tx = await buildTransaction(signer, ixs, blockhash);
  if (tx.wire.length > MAX_TX_BYTES) throw new Error(`transaction is ${tx.wire.length} bytes, over ${MAX_TX_BYTES}`);
  const sig = await rpc.sendTransaction(tx.wire);
  await rpc.confirm(sig, 30_000);
  return sig;
}

async function recordFunding(db: D1Database, epoch: number, e: UsageEntry, signature: string): Promise<void> {
  await db
    .prepare("INSERT OR REPLACE INTO dev_fundings (epoch, manifest_root, amount_micro, requests, signature, funded_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(epoch, e.manifestRoot, e.amountMicro.toString(), e.requests, signature, Date.now())
    .run();
}

export function fundDeps(env: Env, baseUrl: string): FundDeps {
  const e = env as Env & { SOLANA_RPC_URL?: string; CUSP_PROGRAM_ID?: string };
  return {
    db: env.DB,
    rpc: e.SOLANA_RPC_URL ? new JsonRpc(e.SOLANA_RPC_URL) : null,
    operator: env.OPERATOR_KEY ? keySigner(hexSeed(env.OPERATOR_KEY).seed) : null,
    baseUrl,
    exclude: new Set((env.VERIFIER_ACCOUNTS ?? "").split(",").map((s) => s.trim()).filter(Boolean)),
    programId: e.CUSP_PROGRAM_ID ?? CUSP_V2_PROGRAM,
  };
}

/* ---------- what the vaults hold, for GET /v1/dev/vaults ---------- */

export interface VaultView {
  model: string;
  manifest_root: string;
  hf_repo: string;
  quantization: string;
  claim: ChainModel["claim"];
  payout: string | null;
  royalty_bps: number;
  vault: string;
  balance_micro: string;
  accrued_micro: string;
  withdrawn_micro: string;
  last_funded_epoch: number;
  /** Days this job funded the vault (a vault funded by hand or by a test has none). */
  days_funded: number;
}

export interface FundingView {
  epoch: number;
  manifest_root: string;
  model: string | null;
  amount_micro: string;
  requests: number;
  signature: string;
  funded_at: number;
}

type ProgramAccountsRpc = SolanaRpc & { call<T>(method: string, params: unknown[]): Promise<T>; getTokenBalance(account: string): Promise<bigint | null>; commitment?: string };

async function programAccounts(rpc: ProgramAccountsRpc, programId: string, disc: Uint8Array): Promise<Uint8Array[]> {
  const rows = await rpc.call<{ account: { data: [string, string] } }[]>("getProgramAccounts", [programId, { encoding: "base64", commitment: rpc.commitment ?? "confirmed", filters: [{ memcmp: { offset: 0, bytes: encodeBase58(disc) } }] }]);
  return rows.map((r) => Uint8Array.from(atob(r.account.data[0]), (c) => c.charCodeAt(0)));
}

/** Every registered build's vault from chain (balances in the vault's own token account), and the funding history. */
export async function vaultsView(db: D1Database, rpc: ProgramAccountsRpc | null, programId = CUSP_V2_PROGRAM): Promise<{ dev_share_bps: number | null; vaults: VaultView[]; fundings: FundingView[]; funded_total_micro: string }> {
  const { results: hist } = await db
    .prepare("SELECT epoch, manifest_root, amount_micro, requests, signature, funded_at FROM dev_fundings WHERE signature IS NOT NULL ORDER BY epoch DESC, CAST(amount_micro AS INTEGER) DESC LIMIT 200")
    .all<{ epoch: number; manifest_root: string; amount_micro: string; requests: number; signature: string; funded_at: number }>();
  const total = await db.prepare("SELECT COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS t FROM dev_fundings WHERE signature IS NOT NULL").first<{ t: number }>();
  const { results: perVault } = await db.prepare("SELECT manifest_root, COUNT(*) AS days FROM dev_fundings WHERE signature IS NOT NULL GROUP BY manifest_root").all<{ manifest_root: string; days: number }>();
  const days = new Map(perVault.map((r) => [r.manifest_root, Number(r.days)]));
  let vaults: VaultView[] = [];
  let devShareBps: number | null = null;
  if (rpc) {
    const [cfg, modelData, vaultData] = await Promise.all([rpc.getAccountInfo(configPda(programId)), programAccounts(rpc, programId, DISC.modelEntry), programAccounts(rpc, programId, DISC.devVault)]);
    devShareBps = cfg ? decodeConfig(cfg.data).devShareBps : null;
    const models = new Map(modelData.map((b) => decodeModelEntry(b)).map((m) => [m.manifestRoot, m]));
    const vs = vaultData.map((b) => decodeDevVault(b));
    const balances = await Promise.all(vs.map((v) => rpc.getTokenBalance(v.vault)));
    vaults = vs
      .map((v, i) => {
        const m = models.get(v.manifestRoot);
        return {
          model: m?.slug ?? v.manifestRoot.slice(0, 12),
          manifest_root: v.manifestRoot,
          hf_repo: m?.hfRepo ?? "",
          quantization: m?.quantization ?? "",
          claim: m?.claim ?? "unclaimed",
          payout: m?.payout ?? null,
          royalty_bps: m && m.claim === "claimed" ? m.royaltyBps : 0,
          vault: v.vault,
          balance_micro: (balances[i] ?? 0n).toString(),
          accrued_micro: v.accruedMicro.toString(),
          withdrawn_micro: v.withdrawnMicro.toString(),
          last_funded_epoch: v.lastFundedEpoch,
          days_funded: days.get(v.manifestRoot) ?? 0,
        };
      })
      .sort((a, b) => Number(BigInt(b.accrued_micro) - BigInt(a.accrued_micro)) || a.model.localeCompare(b.model));
  }
  const names = new Map(vaults.map((v) => [v.manifest_root, v.model]));
  return {
    dev_share_bps: devShareBps,
    vaults,
    fundings: hist.map((h) => ({ epoch: h.epoch, manifest_root: h.manifest_root, model: names.get(h.manifest_root) ?? null, amount_micro: h.amount_micro, requests: h.requests, signature: h.signature, funded_at: h.funded_at })),
    funded_total_micro: String(total?.t ?? 0),
  };
}
