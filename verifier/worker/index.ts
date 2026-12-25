/**
 * cusp-verifier: the admission loop (src/loop.ts) as a Cloudflare Worker, so new providers are checked without a machine
 * that has to stay on. Each step also recounts what the gateway served since the last one and reports every checked
 * endpoint's tier, flags and score at least hourly; the gateway routes by them (api/src/verifier/standing.ts). A cron wakes one Durable Object every 5 minutes; its alarm does the work, one admission at a
 * time, with a Durable Object's longer limits. Requests go to the gateway over a service binding, bought with ordinary
 * API keys like any buyer's. It is a Worker of its own because a pinned tokenizer takes most of an isolate's memory.
 *
 *   GET  /            what it knows: reference sets, each endpoint's admission and latest verdict, the feed position
 *   POST /references  store a reference set (scripts/put-references.ts), signed with VERIFIER_KEY
 */
import { DurableObject } from "cloudflare:workers";

import { Keypair } from "@solana/web3.js";
import catalogue from "@cusp/gateway/registry/launch-catalogue.json";
import type { FileCache, PinnedTokenizer } from "@cusp/gateway/src/metering/tokenizer";
import { publicKeyOf } from "@cusp/sdk/receipt-v1";

import { GatewayClient, type Fetcher } from "../src/api/client";
import { VERIFIER_AUTH_HEADER, verifyVerifierRequest } from "../src/api/contract";
import { checkReferenceSet, storedPrompts, type ReferenceSet } from "../src/canary/stored";
import { AdmissionLoop } from "../src/loop";
import { ModelRegistry, type CatalogueEntry } from "../src/models";
import { Store, type SqlDb, type SqlValue } from "../src/store";

interface Env {
  RUNNER: DurableObjectNamespace<VerifierRunner>;
  /** The gateway Worker. */
  API: { fetch(url: string, init?: RequestInit): Promise<Response> };
  API_URL: string;
  AUDITS_PER_DAY?: string;
  /** Secret: 32-byte seed as hex. Signs reports (listed in the gateway's VERIFIER_KEYS) and, as an attestor of the program, provider statuses. */
  VERIFIER_KEY?: string;
  /** Secret: JSON array of the buyer accounts' API keys. */
  BUYER_KEYS?: string;
}

const seedOf = (hex: string) => {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("VERIFIER_KEY must be 64 hex characters");
  return { seed: Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16))) };
};

/** node:sqlite's shape over a Durable Object's storage. */
function sqlDb(sql: SqlStorage): SqlDb {
  return {
    exec: (q) => void sql.exec(q),
    prepare: (q) => ({
      get: (...a: SqlValue[]) => sql.exec(q, ...a).toArray()[0],
      all: (...a: SqlValue[]) => sql.exec(q, ...a).toArray(),
      run: (...a: SqlValue[]) => void sql.exec(q, ...a).toArray(),
    }),
  };
}

const CHUNK = 1_000_000;

/** Tokenizer files kept in the object's storage, in rows under its 2 MB limit. */
function fileCache(sql: SqlStorage): FileCache {
  sql.exec("CREATE TABLE IF NOT EXISTS files (sha TEXT NOT NULL, i INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (sha, i))");
  return {
    get: (sha) => {
      const size = Number(sql.exec("SELECT COALESCE(SUM(LENGTH(bytes)), 0) AS n FROM files WHERE sha = ?", sha).one().n);
      if (!size) return null;
      const out = new Uint8Array(size);
      let at = 0;
      for (const r of sql.exec("SELECT bytes FROM files WHERE sha = ? ORDER BY i", sha)) {
        const b = new Uint8Array(r.bytes as ArrayBuffer);
        out.set(b, at);
        at += b.length;
      }
      return out;
    },
    put: (sha, bytes) => {
      sql.exec("DELETE FROM files WHERE sha = ?", sha);
      for (let i = 0; i * CHUNK < bytes.length; i++) sql.exec("INSERT INTO files (sha, i, bytes) VALUES (?, ?, ?)", sha, i, bytes.slice(i * CHUNK, (i + 1) * CHUNK).buffer);
    },
  };
}

export class VerifierRunner extends DurableObject<Env> {
  private readonly store: Store;
  private readonly registry: ModelRegistry;
  /** One tokenizer at a time: two do not fit in an isolate. */
  private tokenizer: { root: string; loaded: Promise<PinnedTokenizer> } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new Store(sqlDb(ctx.storage.sql));
    this.registry = new ModelRegistry((catalogue as unknown as { models: CatalogueEntry[] }).models, fileCache(ctx.storage.sql), undefined, false);
  }

  private references(): ReferenceSet[] {
    const rows = this.store.db.prepare("SELECT v FROM kv WHERE k LIKE 'references|%' ORDER BY k").all() as { v: string }[];
    return rows.map((r) => JSON.parse(r.v) as ReferenceSet);
  }

  private tokenizerFor(root: string): Promise<PinnedTokenizer> | undefined {
    if (this.tokenizer?.root === root) return this.tokenizer.loaded;
    this.tokenizer = null;
    const loaded = this.registry.tokenizer(root);
    if (!loaded) return undefined;
    this.tokenizer = { root, loaded };
    loaded.catch(() => (this.tokenizer = null));
    return loaded;
  }

  /** From the cron: work now, unless it is already working or about to. */
  async wake(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
  }

  override async alarm(): Promise<void> {
    const { VERIFIER_KEY, BUYER_KEYS } = this.env;
    if (!VERIFIER_KEY || !BUYER_KEYS) return console.log("VERIFIER_KEY and BUYER_KEYS are not set: nothing to do");
    const sets = this.references();
    if (!sets.length) return console.log("no reference sets stored: nothing can be checked");
    const seed = seedOf(VERIFIER_KEY);
    const send: Fetcher = (url, init) => this.env.API.fetch(url, init);
    const loop = new AdmissionLoop({
      gateway: new GatewayClient(this.env.API_URL, seed, send),
      keys: JSON.parse(BUYER_KEYS) as string[],
      store: this.store,
      references: () => sets,
      tokenizer: (root) => this.tokenizerFor(root),
      attestor: Keypair.fromSeed(seed.seed),
      auditsPerDay: Number(this.env.AUDITS_PER_DAY ?? "6"),
      log: (s) => {
        console.log(s);
        // The log is public. When a canary ran must not be: a provider could look its request up.
        if (s.startsWith("canary ")) return;
        this.store.set("log", JSON.stringify([`${new Date().toISOString()} ${s}`, ...(JSON.parse(this.store.get("log") ?? "[]") as string[])].slice(0, 30)));
      },
    });
    let more = false;
    try {
      more = await loop.step();
    } catch (e) {
      console.log(`step: ${String(e)}`);
    }
    this.store.set("stepped", String(Date.now()));
    // Another provider is waiting: do not leave it for the next cron.
    if (more) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  async status(): Promise<Record<string, unknown>> {
    return {
      verifier: this.env.VERIFIER_KEY ? publicKeyOf(seedOf(this.env.VERIFIER_KEY)) : null,
      last_step_at: Number(this.store.get("stepped")) || null,
      references: this.references().map((r) => ({ model: r.model, manifest_root: r.manifestRoot, engine: r.engine, generated_at: r.generatedAt, prompts: storedPrompts(r).length, modes: Object.keys(r.modes) })),
      admissions: AdmissionLoop.statesOf(this.store),
      verdicts: this.verdicts(),
      feed: { cursor: this.store.get("feed.cursor") ?? null },
      log: JSON.parse(this.store.get("log") ?? "[]") as string[],
    };
  }

  /** The latest endpoint report per endpoint: tier, flags and score, as posted to the gateway. */
  private verdicts(): Record<string, unknown>[] {
    const rows = this.store.db.prepare("SELECT json FROM reports WHERE kind = 'endpoint' ORDER BY at DESC LIMIT 200").all() as { json: string }[];
    const seen = new Set<string>();
    return rows.flatMap((r) => {
      const v = JSON.parse(r.json) as { at: number; endpoint: { provider: string; model: string; manifestRoot: string }; tier: string; flags: string[]; scoreBps: number | null; coverage: Record<string, unknown> };
      const k = `${v.endpoint.provider}|${v.endpoint.manifestRoot}`;
      if (seen.has(k)) return [];
      seen.add(k);
      // Canary counts stay out: this page is public, and a count that moved would date a canary.
      const score = v.coverage.score as { bps: number; posted: boolean; gate: string } | undefined;
      return [{ provider: v.endpoint.provider, model: v.endpoint.model, at: v.at, tier: v.tier, flags: v.flags, score_bps: v.scoreBps, score: score ? { bps: score.bps, posted: score.posted, gate: score.gate } : null }];
    });
  }

  async putReferences(json: string): Promise<{ model: string; prompts: number }> {
    const set = checkReferenceSet(JSON.parse(json));
    this.store.set(`references|${set.manifestRoot}`, json);
    return { model: set.model, prompts: storedPrompts(set).length };
  }
}

const runner = (env: Env) => env.RUNNER.get(env.RUNNER.idFromName("verifier"));

export default {
  async scheduled(_e: ScheduledController, env: Env): Promise<void> {
    await runner(env).wake();
  },
  async fetch(req: Request, env: Env): Promise<Response> {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/") return Response.json(await runner(env).status(), { headers: { "cache-control": "no-store" } });
    if (req.method === "POST" && path === "/references" && env.VERIFIER_KEY) {
      const body = await req.text();
      const auth = verifyVerifierRequest(req.headers.get(VERIFIER_AUTH_HEADER), "POST", path, body, [publicKeyOf(seedOf(env.VERIFIER_KEY))]);
      if (!auth.ok) return Response.json({ error: auth.reason }, { status: 401 });
      try {
        return Response.json(await runner(env).putReferences(body));
      } catch (e) {
        return Response.json({ error: (e as Error).message }, { status: 400 });
      }
    }
    return Response.json({ error: "no such route" }, { status: 404 });
  },
};
