/**
 * Checks for the CUSP indexer (M8 gate), against a live RPC and indexer:
 *
 *   tsx src/indexer/check.ts reconcile --rpc URL --indexer URL [--program-id ID] [--out FILE]
 *     Drift: compares every CUSP-owned account from RPC getProgramAccounts (at its context slot) with the indexer
 *     (once it has applied that slot), byte for byte. An account that changed after the RPC read is not drift: the
 *     check retries until a read pair is stable. Exits 1 if drift is not 0. (Only this checker calls
 *     getProgramAccounts; it is the reference.)
 *
 *   tsx src/indexer/check.ts parity --rpc URL --indexer URL [--program-id ID] [--out FILE]
 *     App reads: every CuspClient list call through the indexer, on a connection whose getProgramAccounts throws,
 *     must return exactly what the same call returns through RPC.
 */
import { writeFileSync } from "node:fs";

import { Connection, createCuspClient, CUSP_PROGRAM_ID, forbidGetProgramAccounts, indexerAccounts, PublicKey, type CuspClient } from "@cusp/sdk";

import { flags, jsonSafe, need } from "../shared/http";

interface Snap {
  slot: number;
  accounts: Map<string, { data: string; slot?: number; kind?: string | null; deleted?: boolean }>;
}

export interface DriftReport {
  rpcSlot: number;
  indexerSlot: number;
  rpcAccounts: number;
  indexerAccounts: number;
  /** Closed accounts the indexer holds as tombstones (every one was CUSP-owned and is now gone on chain). */
  closedTracked: number;
  byKind: Record<string, number>;
  missing: string[];
  extra: string[];
  mismatched: string[];
  drift: number;
  attempts: number;
}

async function rpcSnapshot(rpc: string, program: PublicKey, minContextSlot: number): Promise<Snap> {
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: [program.toBase58(), { encoding: "base64", commitment: "confirmed", withContext: true, minContextSlot }] }),
  });
  const body = (await res.json()) as { result?: { context: { slot: number }; value: { pubkey: string; account: { data: [string, string] } }[] }; error?: unknown };
  if (!body.result) throw new Error(`getProgramAccounts: ${JSON.stringify(body.error)}`);
  return { slot: body.result.context.slot, accounts: new Map(body.result.value.map((a) => [a.pubkey, { data: a.account.data[0] }])) };
}

async function indexerSnapshot(indexer: string, minSlot: number): Promise<Snap> {
  for (let i = 0; i < 100; i++) {
    const r = await fetch(`${indexer.replace(/\/+$/, "")}/v1/accounts?min_slot=${minSlot}&include_deleted=1`);
    if (r.status === 503) continue;
    if (!r.ok) throw new Error(`indexer: HTTP ${r.status} ${await r.text()}`);
    const body = (await r.json()) as { slot: number; accounts: { pubkey: string; data: string; slot: number; kind: string | null; deleted: boolean }[] };
    return { slot: body.slot, accounts: new Map(body.accounts.map((a) => [a.pubkey, { data: a.data, slot: a.slot, kind: a.kind, deleted: a.deleted }])) };
  }
  throw new Error(`indexer never reached slot ${minSlot}`);
}

export function compare(rpcSnap: Snap, idx: Snap): Omit<DriftReport, "attempts"> & { moved: number } {
  const missing: string[] = [];
  const extra: string[] = [];
  const mismatched: string[] = [];
  let moved = 0;
  // Rows written after the RPC read (slot > rpc slot) say nothing about drift: the pair is retried.
  const newer = (i: { slot?: number }) => (i.slot ?? 0) > rpcSnap.slot;
  for (const [k, v] of rpcSnap.accounts) {
    const i = idx.accounts.get(k);
    if (!i || i.deleted) {
      if (i && newer(i)) moved++;
      else missing.push(k);
    } else if (i.data !== v.data) {
      if (newer(i)) moved++;
      else mismatched.push(k);
    }
  }
  for (const [k, i] of idx.accounts) {
    if (rpcSnap.accounts.has(k) || i.deleted) continue;
    if (newer(i)) moved++;
    else extra.push(k);
  }
  const live = [...idx.accounts.values()].filter((i) => !i.deleted);
  const byKind: Record<string, number> = {};
  for (const i of live) byKind[i.kind ?? "undecoded"] = (byKind[i.kind ?? "undecoded"] ?? 0) + 1;
  return {
    rpcSlot: rpcSnap.slot,
    indexerSlot: idx.slot,
    rpcAccounts: rpcSnap.accounts.size,
    indexerAccounts: live.length,
    closedTracked: idx.accounts.size - live.length,
    byKind,
    missing,
    extra,
    mismatched,
    drift: missing.length + extra.length + mismatched.length,
    moved,
  };
}

export async function reconcile(rpc: string, indexer: string, program: PublicKey, attempts = 10): Promise<DriftReport> {
  const connection = new Connection(rpc, "confirmed");
  let last: ReturnType<typeof compare> | undefined;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const rpcSnap = await rpcSnapshot(rpc, program, await connection.getSlot("confirmed"));
    const idx = await indexerSnapshot(indexer, rpcSnap.slot);
    last = compare(rpcSnap, idx);
    // A missing account may also just be newer than the indexer's slot if it was created after; retry until a pair is
    // stable (no account moved between the two reads) before calling anything drift.
    if (last.moved === 0) {
      const { moved: _moved, ...r } = last;
      return { ...r, attempts: attempt };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const { moved: _moved, ...r } = last!;
  return { ...r, attempts };
}

type Check = { name: string; same: boolean; rpc: number; indexed: number };

/** parity(), repeated while the chain moves between the two reads (any difference), up to `attempts` times. */
export async function parityStable(rpc: string, indexer: string, programId: PublicKey, attempts = 5): Promise<{ checks: Check[]; indexerCalls: number; attempts: number }> {
  let last: { checks: Check[]; indexerCalls: number } | undefined;
  for (let a = 1; a <= attempts; a++) {
    last = await parity(rpc, indexer, programId);
    if (last.checks.every((c) => c.same)) return { ...last, attempts: a };
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { ...last!, attempts };
}

export async function parity(rpc: string, indexer: string, programId: PublicKey): Promise<{ checks: Check[]; indexerCalls: number }> {
  const viaRpc = createCuspClient({ connection: new Connection(rpc, "confirmed"), programId });
  const strict = forbidGetProgramAccounts(new Connection(rpc, "confirmed"));
  const source = indexerAccounts(indexer, { connection: strict });
  const viaIndexer = createCuspClient({ connection: strict, programId, accounts: source });
  const canon = (x: unknown) => JSON.stringify(x, jsonSafe);
  const checks: Check[] = [];
  const check = async (name: string, read: (c: CuspClient) => Promise<unknown[]>) => {
    const [a, b] = [await read(viaRpc), await read(viaIndexer)];
    checks.push({ name, same: canon(a) === canon(b), rpc: a.length, indexed: b.length });
  };
  const models = await viaRpc.listModels();
  const providers = await viaRpc.listProviders();
  const channels = await viaRpc.listChannels();
  await check("listModels", (c) => c.listModels());
  await check("listProviders", (c) => c.listProviders());
  await check("listBlocks", (c) => c.listBlocks());
  for (const p of providers.slice(0, 3)) await check(`listBlocks(provider ${p.name})`, (c) => c.listBlocks({ provider: p.address }));
  for (const m of models.slice(0, 2)) await check(`listBlocks(model ${m.modelId})`, (c) => c.listBlocks({ model: m.address }));
  await check("listChannels", async (c) => sortBy(await c.listChannels()));
  for (const ch of channels.slice(0, 3)) {
    await check(`listChannels(owner ${ch.owner.toBase58().slice(0, 6)})`, async (c) => sortBy(await c.listChannels({ owner: ch.owner })));
    await check(`listChannels(block ${ch.block.toBase58().slice(0, 6)})`, async (c) => sortBy(await c.listChannels({ block: ch.block })));
  }
  await check("listListings", (c) => c.listListings());
  await check("getCurve", (c) => c.getCurve());
  return { checks, indexerCalls: source.calls };
}

const sortBy = <T extends { address: PublicKey }>(xs: T[]) => [...xs].sort((a, b) => a.address.toBase58().localeCompare(b.address.toBase58()));

async function main(): Promise<void> {
  const [mode] = process.argv.slice(2);
  const f = flags(process.argv.slice(3));
  const rpc = need(f, "rpc", "CUSP_RPC");
  const indexer = need(f, "indexer", "CUSP_INDEXER");
  const program = f["program-id"] ? new PublicKey(f["program-id"]) : CUSP_PROGRAM_ID;
  if (mode === "reconcile") {
    const r = await reconcile(rpc, indexer, program);
    if (f.out) writeFileSync(f.out, JSON.stringify(r, null, 2));
    console.log(`drift ${r.drift}: rpc ${r.rpcAccounts} accounts at slot ${r.rpcSlot}, indexer ${r.indexerAccounts} at slot ${r.indexerSlot} ${JSON.stringify(r.byKind)}, ${r.closedTracked} closed accounts tracked; missing ${r.missing.length}, extra ${r.extra.length}, mismatched ${r.mismatched.length} (attempt ${r.attempts})`);
    process.exit(r.drift === 0 ? 0 : 1);
  } else if (mode === "parity") {
    const r = await parityStable(rpc, indexer, program);
    if (f.out) writeFileSync(f.out, JSON.stringify(r, null, 2));
    for (const c of r.checks) console.log(`${c.same ? "same" : "DIFF"}  ${c.name}: rpc ${c.rpc}, indexer ${c.indexed}`);
    console.log(`${r.indexerCalls} indexer reads, 0 getProgramAccounts (forbidden on the app connection); attempt ${r.attempts}`);
    process.exit(r.checks.every((c) => c.same) ? 0 : 1);
  } else {
    console.error("usage: check.ts reconcile|parity --rpc URL --indexer URL [--program-id ID] [--out FILE]");
    process.exit(2);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
