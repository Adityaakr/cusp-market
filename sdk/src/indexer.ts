/**
 * Reading CUSP accounts from the indexer (indexer/ in this repo: Yellowstone gRPC -> Carbon -> Postgres) instead of
 * RPC `getProgramAccounts`. Pass `accounts: indexerAccounts(url, { connection })` to `createCuspClient`, and every
 * list call (models, providers, blocks, channels, listings, the curve) reads the indexer; single-account reads still
 * use `getAccountInfo`. The indexer serves each account's raw bytes, which the client decodes with the same Anchor coder
 * it uses for RPC data, so the views are identical.
 *
 * Freshness: by default each list call first asks RPC for the confirmed slot (one cheap `getSlot`) and requires the
 * indexer to have applied it (`min_slot`), so a read issued after a confirmed write sees that write. The indexer waits
 * up to 2 s for itself to catch up, then answers 503; this client retries until `waitMs`, then throws.
 */
import { Connection, PublicKey } from "@solana/web3.js";

/** The Anchor account namespaces CuspClient lists, and the IDL account names the indexer stores them under. */
export const INDEXED_ACCOUNTS = {
  modelEntry: "ModelEntry",
  provider: "Provider",
  block: "Block",
  channel: "Channel",
  listing: "Listing",
} as const;
export type IndexedNamespace = keyof typeof INDEXED_ACCOUNTS;

export interface MemcmpFilter {
  memcmp: { offset: number; bytes: string };
}

export interface RawProgramAccount {
  publicKey: PublicKey;
  data: Buffer;
  /** Slot of the write the indexer holds for this account. */
  slot: number;
}

/** Where CuspClient's list calls get program accounts from. */
export interface AccountSource {
  all(namespace: IndexedNamespace, filters: MemcmpFilter[]): Promise<RawProgramAccount[]>;
}

export interface IndexerOptions {
  /** Used for the confirmed slot that reads must reflect. Without it, reads are as fresh as the indexer is. */
  connection?: Connection;
  /** "rpc-slot" (default with a connection): require the indexer to have applied the current confirmed slot. */
  freshness?: "rpc-slot" | "none";
  /** Total time to keep retrying a behind (503) or unreachable indexer. Default 15 s. */
  waitMs?: number;
  fetch?: typeof fetch;
}

export class IndexerError extends Error {}

interface IndexerAccount {
  pubkey: string;
  lamports: number;
  slot: number;
  kind: string | null;
  data: string;
}

export function indexerAccounts(url: string, opts: IndexerOptions = {}): AccountSource & { health(): Promise<{ slot: number | null; live: number; deleted: number }>; calls: number } {
  const base = url.replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;
  const freshness = opts.freshness ?? (opts.connection ? "rpc-slot" : "none");
  const waitMs = opts.waitMs ?? 15_000;
  const source = {
    calls: 0,
    async health() {
      const r = await doFetch(`${base}/v1/health`);
      if (!r.ok) throw new IndexerError(`indexer health: HTTP ${r.status}`);
      return (await r.json()) as { slot: number | null; live: number; deleted: number };
    },
    async all(namespace: IndexedNamespace, filters: MemcmpFilter[]): Promise<RawProgramAccount[]> {
      source.calls++;
      const q = new URLSearchParams({ kind: INDEXED_ACCOUNTS[namespace] });
      for (const f of filters) q.append("memcmp", `${f.memcmp.offset}:${f.memcmp.bytes}`);
      if (freshness === "rpc-slot") {
        if (!opts.connection) throw new IndexerError("rpc-slot freshness needs a connection");
        q.set("min_slot", String(await opts.connection.getSlot("confirmed")));
      }
      const deadline = Date.now() + waitMs;
      for (let attempt = 0; ; attempt++) {
        let status = 0;
        let detail = "";
        try {
          const r = await doFetch(`${base}/v1/accounts?${q}`);
          status = r.status;
          if (r.ok) {
            const body = (await r.json()) as { slot: number; accounts: IndexerAccount[] };
            return body.accounts.map((a) => ({ publicKey: new PublicKey(a.pubkey), data: Buffer.from(a.data, "base64"), slot: a.slot }));
          }
          detail = await r.text();
          if (status !== 503) throw new IndexerError(`indexer: HTTP ${status} ${detail}`);
        } catch (e) {
          if (e instanceof IndexerError) throw e;
          detail = (e as Error).message;
        }
        if (Date.now() >= deadline) throw new IndexerError(`indexer not ready after ${waitMs} ms: ${status || "unreachable"} ${detail}`);
        await new Promise((r) => setTimeout(r, Math.min(1000, 100 * 2 ** attempt)));
      }
    },
  };
  return source;
}

/**
 * Makes `getProgramAccounts` on this connection throw. Apps that read through the indexer use it to prove (and keep)
 * the M8 gate: zero getProgramAccounts calls from the app.
 */
export function forbidGetProgramAccounts(connection: Connection): Connection {
  (connection as unknown as { getProgramAccounts: () => never }).getProgramAccounts = () => {
    throw new Error("getProgramAccounts is disabled here: read program accounts through the indexer");
  };
  return connection;
}
