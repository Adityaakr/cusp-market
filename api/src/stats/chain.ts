/**
 * The CUSP program's transactions, read from Solana into D1 `chain_txs` (migration 0027): first the list of signatures,
 * then each transaction once, for the instruction it carries, who signed it and the USDC it moved. Finalized blocks
 * only. Resumable at any point: signatures are stored oldest first, so the newest row is always where to go on from.
 */
import { sha256 } from "@noble/hashes/sha256";
import { decodeBase58 } from "@cusp/sdk/base58";

/** Every instruction of the program (sdk/src/program/idl/cusp.json; a test keeps the two equal). */
export const INSTRUCTIONS = [
  "accept_admin", "add_receipt_key", "add_stake", "allow_stake_mint", "anchor_epoch", "attest_model_claim", "challenge_model_claim", "close_offer", "correct_model",
  "disallow_stake_mint", "distribute_pool", "finalize_model_claim", "fund_dev_vaults", "init_config", "post_score", "propose_admin", "register_model",
  "register_provider", "remove_receipt_key", "request_unstake", "resolve_model_claim", "set_leg2_channel", "set_paused", "set_provider_status", "set_role",
  "set_royalty", "set_usdc_mint", "sweep_unclaimed", "update_config", "update_provider", "upsert_offer", "withdraw_royalty", "withdraw_stake",
] as const;

/** Instructions only CUSP's own keys can send: the admin, the operator and the verifier. */
export const OPERATOR_KINDS: ReadonlySet<string> = new Set([
  "accept_admin", "allow_stake_mint", "anchor_epoch", "attest_model_claim", "correct_model", "disallow_stake_mint", "distribute_pool", "fund_dev_vaults", "init_config",
  "post_score", "program", "propose_admin", "resolve_model_claim", "set_leg2_channel", "set_paused", "set_provider_status", "set_role", "set_usdc_mint", "sweep_unclaimed", "update_config",
]);

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
/** Anchor's instruction discriminator: the first 8 bytes of sha256("global:<name>"). */
export const discriminator = (name: string) => hex(sha256(new TextEncoder().encode(`global:${name}`)).subarray(0, 8));
const BY_DISC = new Map<string, string>(INSTRUCTIONS.map((n) => [discriminator(n), n]));

/** The USDC an instruction names, from its Borsh arguments; null for the ones that move none or do not say. */
function amountOf(kind: string, data: Uint8Array): bigint | null {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  if (kind === "register_provider") {
    o += 4 + v.getUint32(o, true); // name
    o += 4 + v.getUint32(o, true); // manifest_uri
    return v.getBigUint64(o + 32, true); // manifest_hash, then the stake
  }
  if (kind === "add_stake" || kind === "withdraw_royalty") return v.getBigUint64(o, true);
  if (kind === "fund_dev_vaults" || kind === "distribute_pool") return v.getBigUint64(o + 8, true); // epoch, then the total
  return null;
}

interface RawInstruction {
  programIdIndex: number;
  accounts: number[];
  data: string;
}
export interface RawTx {
  meta: { innerInstructions?: { instructions: RawInstruction[] }[] | null; loadedAddresses?: { writable: string[]; readonly: string[] } | null } | null;
  transaction: { message: { accountKeys: string[]; instructions: RawInstruction[] } };
}

/**
 * What a transaction did on the program: its first program instruction, whose first account is the one that signed for it.
 * A transaction with none of them (a deploy or upgrade names the program without calling it) is "program".
 */
export function readTx(tx: RawTx, programId: string): { kind: string; signer: string; amount: string | null } {
  const m = tx.transaction.message;
  const keys = [...m.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const all = [...m.instructions, ...(tx.meta?.innerInstructions ?? []).flatMap((i) => i.instructions)];
  for (const ix of all) {
    if (keys[ix.programIdIndex] !== programId) continue;
    const data = decodeBase58(ix.data);
    const kind = BY_DISC.get(hex(data.subarray(0, 8)));
    if (!kind) continue;
    let amount: bigint | null = null;
    try {
      amount = amountOf(kind, data);
    } catch {
      /* arguments shorter than the layout: the kind still stands */
    }
    return { kind, signer: keys[ix.accounts[0] ?? 0] ?? keys[0]!, amount: amount?.toString() ?? null };
  }
  return { kind: "program", signer: keys[0]!, amount: null };
}

interface SignatureRow {
  signature: string;
  slot: number;
  blockTime: number | null;
  err: unknown;
}
export interface ChainRpc {
  call<T>(method: string, params: unknown[]): Promise<T>;
}

const PAGE = 1000;
/** Transactions read per pass: with the signature pages this stays under the free plan's 50 outside requests. */
export const READ_PER_PASS = 30;
const AT_ONCE = 5;
/** A transaction the RPC never returns is counted as "unknown" after this many tries. */
const MAX_TRIES = 5;

/** One pass. `left` is how many transactions still have to be read. */
export async function syncChain(db: D1Database, rpc: ChainRpc, programId: string, now: number, readPerPass = READ_PER_PASS): Promise<{ added: number; read: number; left: number }> {
  const newest = await db.prepare("SELECT signature FROM chain_txs ORDER BY rowid DESC LIMIT 1").first<{ signature: string }>();
  const found: SignatureRow[] = [];
  for (let before: string | undefined; ; ) {
    const page = await rpc.call<SignatureRow[]>("getSignaturesForAddress", [programId, { limit: PAGE, commitment: "finalized", ...(before ? { before } : {}), ...(newest ? { until: newest.signature } : {}) }]);
    found.push(...page);
    if (page.length < PAGE) break;
    before = page[page.length - 1]!.signature;
  }
  found.reverse();
  for (let i = 0; i < found.length; i += 50) {
    await db.batch(found.slice(i, i + 50).map((s) => db.prepare("INSERT OR IGNORE INTO chain_txs (signature, slot, at, ok) VALUES (?, ?, ?, ?)").bind(s.signature, s.slot, s.blockTime ? s.blockTime * 1000 : now, s.err === null ? 1 : 0)));
  }

  const todo = (await db.prepare("SELECT signature, tries FROM chain_txs WHERE kind IS NULL ORDER BY tries, rowid LIMIT ?").bind(readPerPass).all<{ signature: string; tries: number }>()).results;
  let read = 0;
  for (let i = 0; i < todo.length; i += AT_ONCE) {
    const done = await Promise.all(
      todo.slice(i, i + AT_ONCE).map(async ({ signature, tries }) => {
        const tx = await rpc.call<RawTx | null>("getTransaction", [signature, { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 0 }]).catch(() => null);
        if (tx) {
          const r = readTx(tx, programId);
          read++;
          return db.prepare("UPDATE chain_txs SET kind = ?, signer = ?, amount_micro = ? WHERE signature = ?").bind(r.kind, r.signer, r.amount, signature);
        }
        return db.prepare("UPDATE chain_txs SET tries = tries + 1, kind = ? WHERE signature = ?").bind(tries + 1 >= MAX_TRIES ? "unknown" : null, signature);
      }),
    );
    await db.batch(done);
  }
  const left = (await db.prepare("SELECT COUNT(*) AS n FROM chain_txs WHERE kind IS NULL").first<{ n: number }>())?.n ?? 0;
  await db.prepare("INSERT INTO stats_state (key, value, at) VALUES ('chain', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at").bind(String(left), now).run();
  return { added: found.length, read, left };
}
