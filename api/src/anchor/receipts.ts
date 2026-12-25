/**
 * Hourly receipts anchors (docs/spec.md section 8, "Evidence"): for each unix hour that has ended, the Merkle root of
 * that hour's billed receipts goes on chain through `anchor_epoch` (kind Receipts), signed by the program's operator
 * (OPERATOR_KEY). The leaf file is served at `/v1/anchors/receipts/{epoch}.json`; `leaves_hash` is sha256 of those
 * exact bytes, so anyone can rebuild the root and check a receipt's proof (`/v1/generation`'s `anchor`).
 *
 * Trees follow sdk/src/program/merkle.ts: leaf = sha256(0x00 ‖ "cusp.rcpt.v1" ‖ receiptHash), node =
 * sha256(0x01 ‖ min ‖ max), leaves sorted and deduplicated, an odd node carried up. Hours with no receipts get no
 * anchor (no rent spent on empty ones).
 */
import { sha256 } from "@noble/hashes/sha256";
import type { Env } from "../env";
import { hexSeed } from "../env";
import { buildTransaction, concat, findProgramAddress, JsonRpc, keySigner, SYSTEM_PROGRAM, u32le, u64le, type Instruction, type SolanaRpc, type TxSigner } from "../payments/solana";

export const CUSP_V2_PROGRAM = "84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE";
/** `anchor_epoch` discriminator (sdk/src/program/idl/cusp.json; a test keeps them equal). */
export const ANCHOR_EPOCH_DISCRIMINATOR = Uint8Array.of(131, 49, 50, 98, 248, 205, 21, 238);
export const KIND_RECEIPTS = 0;
const HOUR_MS = 3_600_000;
/** Wait this long past the hour so requests that started in it have finished and been recorded. */
export const SETTLE_DELAY_MS = 10 * 60_000;
/** At most this many hours anchored per cron run (catch-up after an outage). */
const MAX_PER_RUN = 3;
/** How far back a missed hour is still anchored. */
const LOOKBACK_HOURS = 48;

const enc = new TextEncoder();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}
const leafHash = (receiptHash: string) => sha256(concat(Uint8Array.of(0), enc.encode("cusp.rcpt.v1"), unhex(receiptHash)));
const nodeHash = (a: Uint8Array, b: Uint8Array) => (compare(a, b) <= 0 ? sha256(concat(Uint8Array.of(1), a, b)) : sha256(concat(Uint8Array.of(1), b, a)));

function levels(receiptHashes: string[]): Uint8Array[][] {
  const sorted = receiptHashes.map(leafHash).sort(compare).filter((h, i, a) => i === 0 || compare(h, a[i - 1]!) !== 0);
  const out = [sorted];
  while (out[out.length - 1]!.length > 1) {
    const cur = out[out.length - 1]!;
    const next: Uint8Array[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? nodeHash(cur[i]!, cur[i + 1]!) : cur[i]!);
    out.push(next);
  }
  return out;
}

export function receiptsRoot(receiptHashes: string[]): string {
  const l = levels(receiptHashes);
  return hex(l[l.length - 1]![0]!);
}

export function receiptProof(receiptHashes: string[], receiptHash: string): string[] | null {
  const l = levels(receiptHashes);
  const target = leafHash(receiptHash);
  let idx = l[0]!.findIndex((h) => compare(h, target) === 0);
  if (idx < 0) return null;
  const proof: string[] = [];
  for (let k = 0; k < l.length - 1; k++) {
    if ((idx ^ 1) < l[k]!.length) proof.push(hex(l[k]![idx ^ 1]!));
    idx >>= 1;
  }
  return proof;
}

export function verifyReceiptProof(root: string, receiptHash: string, proof: string[]): boolean {
  let h = leafHash(receiptHash);
  for (const p of proof) h = nodeHash(h, unhex(p));
  return hex(h) === root;
}

/** The published leaf file: deterministic bytes, so `leaves_hash` can be checked by anyone. */
export function leafFile(epoch: number, receiptHashes: string[]): string {
  return JSON.stringify({ kind: "receipts", epoch, leaf: "sha256(0x00 || 'cusp.rcpt.v1' || receiptHash)", receipts: [...new Set(receiptHashes)].sort() });
}

export function anchorPda(kind: number, epoch: number, programId = CUSP_V2_PROGRAM): string {
  return findProgramAddress([enc.encode("anchor"), Uint8Array.of(kind), u64le(BigInt(epoch))], programId)[0];
}

export function anchorEpochIx(poster: string, a: { kind: number; epoch: number; root: string; leavesHash: string; uri: string; count: number }, programId = CUSP_V2_PROGRAM): Instruction {
  const uri = enc.encode(a.uri);
  const data = concat(ANCHOR_EPOCH_DISCRIMINATOR, Uint8Array.of(a.kind), u64le(BigInt(a.epoch)), unhex(a.root), unhex(a.leavesHash), u32le(uri.length), uri, u32le(a.count));
  return {
    programId,
    keys: [
      { pubkey: poster, isSigner: true, isWritable: true },
      { pubkey: findProgramAddress([enc.encode("config")], programId)[0], isSigner: false, isWritable: false },
      { pubkey: anchorPda(a.kind, a.epoch, programId), isSigner: false, isWritable: true },
      { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
    ],
    data,
  };
}

/** The EpochAnchor account's root (after the 8-byte discriminator: kind u8, epoch u64, root [32]). */
export function anchoredRoot(data: Uint8Array): string | null {
  return data.length >= 49 ? hex(data.slice(17, 49)) : null;
}

interface AnchorDeps {
  db: D1Database;
  rpc: SolanaRpc | null;
  poster: TxSigner | null;
  baseUrl: string;
  programId?: string;
  now?: number;
}

export interface AnchorResult {
  epoch: number;
  count: number;
  root: string | null;
  signature: string | null;
  error?: string;
}

/** Anchor the hours that have ended and are not yet recorded, oldest first. */
export async function anchorReceipts(d: AnchorDeps): Promise<AnchorResult[]> {
  const now = d.now ?? Date.now();
  const last = Math.floor((now - SETTLE_DELAY_MS) / HOUR_MS) - 1;
  const first = last - LOOKBACK_HOURS + 1;
  // Only hours that hold billed receipts and are not yet on chain; empty hours need nothing.
  const { results } = await d.db
    .prepare(
      `SELECT DISTINCT CAST(created_at / ${HOUR_MS} AS INTEGER) AS epoch FROM requests
        WHERE status = 'ok' AND receipt_hash IS NOT NULL AND created_at >= ? AND created_at < ?
          AND CAST(created_at / ${HOUR_MS} AS INTEGER) NOT IN (SELECT epoch FROM anchors WHERE kind = 'receipts' AND signature IS NOT NULL)
        ORDER BY epoch LIMIT ${MAX_PER_RUN}`,
    )
    .bind(first * HOUR_MS, (last + 1) * HOUR_MS)
    .all<{ epoch: number }>();
  const todo = results.map((r) => r.epoch);
  const out: AnchorResult[] = [];
  for (const epoch of todo) out.push(await anchorHour(d, epoch, now));
  return out;
}

async function anchorHour(d: AnchorDeps, epoch: number, now: number): Promise<AnchorResult> {
  const { results } = await d.db
    .prepare("SELECT receipt_hash FROM requests WHERE status = 'ok' AND receipt_hash IS NOT NULL AND created_at >= ? AND created_at < ?")
    .bind(epoch * HOUR_MS, (epoch + 1) * HOUR_MS)
    .all<{ receipt_hash: string }>();
  const hashes = [...new Set(results.map((r) => r.receipt_hash))].sort();
  if (!hashes.length) return { epoch, count: 0, root: null, signature: null };
  const root = receiptsRoot(hashes);
  const file = leafFile(epoch, hashes);
  const leavesHash = hex(sha256(enc.encode(file)));
  const uri = `${d.baseUrl.replace(/\/+$/, "")}/v1/anchors/receipts/${epoch}.json`;
  await d.db
    .prepare("INSERT OR REPLACE INTO anchors (kind, epoch, root, count, uri, leaves_hash, leaves, signature, posted_at) VALUES ('receipts', ?, ?, ?, ?, ?, ?, NULL, ?)")
    .bind(epoch, root, hashes.length, uri, leavesHash, JSON.stringify(hashes), now)
    .run();
  if (!d.rpc || !d.poster) return { epoch, count: hashes.length, root, signature: null, error: "no operator key or RPC: recorded, not posted" };
  try {
    const pda = anchorPda(KIND_RECEIPTS, epoch, d.programId);
    const existing = await d.rpc.getAccountInfo(pda);
    let signature: string;
    if (existing) {
      // Already on chain (a retry after a lost confirmation): keep it only if it is the same root.
      if (anchoredRoot(existing.data) !== root) throw new Error(`hour ${epoch} is anchored on chain with another root`);
      signature = "on-chain";
    } else {
      const ix = anchorEpochIx(d.poster.publicKey, { kind: KIND_RECEIPTS, epoch, root, leavesHash, uri, count: hashes.length }, d.programId);
      const { blockhash } = await d.rpc.getLatestBlockhash();
      const tx = await buildTransaction(d.poster, [ix], blockhash);
      signature = await d.rpc.sendTransaction(tx.wire);
      await d.rpc.confirm(signature, 30_000);
    }
    await d.db.prepare("UPDATE anchors SET signature = ?, posted_at = ? WHERE kind = 'receipts' AND epoch = ?").bind(signature, Date.now(), epoch).run();
    return { epoch, count: hashes.length, root, signature };
  } catch (e) {
    return { epoch, count: hashes.length, root, signature: null, error: e instanceof Error ? e.message : String(e) };
  }
}

export function anchorDeps(env: Env, baseUrl: string): AnchorDeps {
  const rpcUrl = (env as unknown as { SOLANA_RPC_URL?: string }).SOLANA_RPC_URL;
  return {
    db: env.DB,
    rpc: rpcUrl ? new JsonRpc(rpcUrl) : null,
    poster: env.OPERATOR_KEY ? keySigner(hexSeed(env.OPERATOR_KEY).seed) : null,
    baseUrl,
    programId: (env as unknown as { CUSP_PROGRAM_ID?: string }).CUSP_PROGRAM_ID ?? CUSP_V2_PROGRAM,
  };
}

/** The anchor proof for one receipt, for `/v1/generation` (null until its hour is anchored). */
export async function anchorFor(db: D1Database, createdAt: number, receiptHash: string | null): Promise<null | { kind: "receipts"; epoch: number; root: string; proof: string[]; signature: string | null; uri: string | null; leaves_hash: string | null }> {
  if (!receiptHash) return null;
  const epoch = Math.floor(createdAt / HOUR_MS);
  const row = await db.prepare("SELECT root, leaves, signature, uri, leaves_hash FROM anchors WHERE kind = 'receipts' AND epoch = ? AND count > 0").bind(epoch).first<{ root: string; leaves: string; signature: string | null; uri: string | null; leaves_hash: string | null }>();
  if (!row) return null;
  const proof = receiptProof(JSON.parse(row.leaves) as string[], receiptHash);
  if (!proof) return null;
  return { kind: "receipts", epoch, root: row.root, proof, signature: row.signature, uri: row.uri, leaves_hash: row.leaves_hash };
}

/** The latest anchors, newest period first. An epoch counts hours for receipts and days for usage and scores, so both are ordered by the hour they start. */
export async function latestAnchors(db: D1Database, limit = 48) {
  const { results } = await db
    .prepare("SELECT kind, epoch, root, count, uri, leaves_hash, signature, posted_at FROM anchors WHERE count > 0 ORDER BY epoch * (CASE kind WHEN 'receipts' THEN 1 ELSE 24 END) DESC LIMIT ?")
    .bind(limit)
    .all<{ kind: string; epoch: number; root: string; count: number; uri: string; leaves_hash: string; signature: string | null; posted_at: number }>();
  return results;
}
