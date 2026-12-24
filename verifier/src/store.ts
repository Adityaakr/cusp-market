/**
 * The verifier's own state, in one SQLite database (a node:sqlite file, or a Durable Object's storage in the Worker): canaries it bought, recounts, cached reference outputs,
 * the outcomes the score reads, reports waiting to be posted, and the feed cursor. Nothing here is authoritative for
 * anyone else: the api holds the directory, and the chain holds the anchored roots.
 */
import type { Report } from "./api/contract";
import type { Calibration, MarginSummary } from "./difr/stats";
import type { Outcome } from "./score/window";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS canaries (
  request_id TEXT PRIMARY KEY, at INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, manifest_root TEXT NOT NULL,
  prompt_id TEXT NOT NULL, max_tokens INTEGER NOT NULL, purpose TEXT NOT NULL, ok INTEGER NOT NULL, pass INTEGER NOT NULL,
  prefix_share REAL, ttft_ms INTEGER, tps REAL, checks TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS canaries_endpoint ON canaries (provider, manifest_root, at);
CREATE TABLE IF NOT EXISTS recounts (
  request_id TEXT PRIMARY KEY, at INTEGER NOT NULL, provider TEXT NOT NULL, manifest_root TEXT NOT NULL, recountable INTEGER NOT NULL,
  usage_ok INTEGER, disallowed_prompt INTEGER NOT NULL DEFAULT 0, disallowed_completion INTEGER NOT NULL DEFAULT 0,
  reported_completion INTEGER, counted_completion INTEGER, counted_prompt INTEGER, buyer_credit TEXT NOT NULL DEFAULT '0', reason TEXT);
CREATE INDEX IF NOT EXISTS recounts_endpoint ON recounts (provider, manifest_root, at);
CREATE TABLE IF NOT EXISTS reference (key TEXT PRIMARY KEY, output TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outcomes (request_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS outcomes_epoch ON outcomes (epoch);
CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL, posted_at INTEGER);
CREATE TABLE IF NOT EXISTS usage (request_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL, manifest_root TEXT NOT NULL, buyer TEXT NOT NULL, share TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS usage_epoch ON usage (epoch);
CREATE TABLE IF NOT EXISTS difr (request_id TEXT PRIMARY KEY, at INTEGER NOT NULL, provider TEXT NOT NULL, manifest_root TEXT NOT NULL, key TEXT NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS difr_endpoint ON difr (provider, manifest_root, at);
`;

export interface DifrRow extends MarginSummary {
  requestId: string;
  at: number;
  provider: string;
  manifestRoot: string;
  /** Deployment class the margins are judged against (difr/stats.ts deploymentKey). */
  key: string;
}

export interface CanaryRow {
  requestId: string;
  at: number;
  provider: string;
  model: string;
  manifestRoot: string;
  promptId: string;
  maxTokens: number;
  purpose: "admission" | "audit";
  ok: boolean;
  pass: boolean;
  prefixShare: number | null;
  ttftMs: number | null;
  tps: number | null;
  checks: { name: string; ok: boolean; detail?: string }[];
}

export interface RecountRow {
  requestId: string;
  at: number;
  provider: string;
  manifestRoot: string;
  recountable: boolean;
  usageOk: boolean | null;
  disallowedPrompt: number;
  disallowedCompletion: number;
  reportedCompletion: number | null;
  countedCompletion: number | null;
  countedPrompt: number | null;
  buyerCreditMicro: bigint;
  reason: string | null;
}

const reviveOutcome = (s: string): Outcome => {
  const o = JSON.parse(s) as Outcome & { spentMicro: string };
  return { ...o, spentMicro: BigInt(o.spentMicro) };
};

/** The part of node:sqlite's `DatabaseSync` used here. */
export interface SqlDb {
  exec(sql: string): void;
  prepare(sql: string): { get(...args: SqlValue[]): unknown; all(...args: SqlValue[]): unknown[]; run(...args: SqlValue[]): unknown };
}
export type SqlValue = string | number | null;

/** Opened by name at run time: the Workers runtime has no node:sqlite to import. */
function openFile(path: string): SqlDb {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  return db as unknown as SqlDb;
}

export class Store {
  readonly db: SqlDb;

  constructor(db: string | SqlDb = ":memory:") {
    this.db = typeof db === "string" ? openFile(db) : db;
    this.db.exec(SCHEMA);
  }

  get(k: string): string | null {
    const r = this.db.prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: string } | undefined;
    return r?.v ?? null;
  }

  set(k: string, v: string): void {
    this.db.prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v);
  }

  addCanary(c: CanaryRow): void {
    this.db
      .prepare("INSERT OR REPLACE INTO canaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(c.requestId, c.at, c.provider, c.model, c.manifestRoot, c.promptId, c.maxTokens, c.purpose, c.ok ? 1 : 0, c.pass ? 1 : 0, c.prefixShare, c.ttftMs, c.tps, JSON.stringify(c.checks));
  }

  canaries(provider: string, manifestRoot: string, sinceMs: number): CanaryRow[] {
    const rows = this.db.prepare("SELECT * FROM canaries WHERE provider = ? AND manifest_root = ? AND at >= ? ORDER BY at").all(provider, manifestRoot, sinceMs) as Record<string, unknown>[];
    return rows.map((r) => ({
      requestId: r.request_id as string,
      at: Number(r.at),
      provider: r.provider as string,
      model: r.model as string,
      manifestRoot: r.manifest_root as string,
      promptId: r.prompt_id as string,
      maxTokens: Number(r.max_tokens),
      purpose: r.purpose as "admission" | "audit",
      ok: !!r.ok,
      pass: !!r.pass,
      prefixShare: r.prefix_share === null ? null : Number(r.prefix_share),
      ttftMs: r.ttft_ms === null ? null : Number(r.ttft_ms),
      tps: r.tps === null ? null : Number(r.tps),
      checks: JSON.parse(r.checks as string),
    }));
  }

  hasRecount(requestId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM recounts WHERE request_id = ?").get(requestId);
  }

  addRecount(r: RecountRow): void {
    this.db
      .prepare("INSERT OR REPLACE INTO recounts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(r.requestId, r.at, r.provider, r.manifestRoot, r.recountable ? 1 : 0, r.usageOk === null ? null : r.usageOk ? 1 : 0, r.disallowedPrompt, r.disallowedCompletion, r.reportedCompletion, r.countedCompletion, r.countedPrompt, r.buyerCreditMicro.toString(), r.reason);
  }

  recounts(provider: string, manifestRoot: string, sinceMs: number): RecountRow[] {
    const rows = this.db.prepare("SELECT * FROM recounts WHERE provider = ? AND manifest_root = ? AND at >= ? ORDER BY at").all(provider, manifestRoot, sinceMs) as Record<string, unknown>[];
    return rows.map((r) => ({
      requestId: r.request_id as string,
      at: Number(r.at),
      provider: r.provider as string,
      manifestRoot: r.manifest_root as string,
      recountable: !!r.recountable,
      usageOk: r.usage_ok === null ? null : !!r.usage_ok,
      disallowedPrompt: Number(r.disallowed_prompt),
      disallowedCompletion: Number(r.disallowed_completion),
      reportedCompletion: r.reported_completion === null ? null : Number(r.reported_completion),
      countedCompletion: r.counted_completion === null ? null : Number(r.counted_completion),
      countedPrompt: r.counted_prompt === null ? null : Number(r.counted_prompt),
      buyerCreditMicro: BigInt(r.buyer_credit as string),
      reason: (r.reason as string | null) ?? null,
    }));
  }

  reference(key: string): unknown | null {
    const r = this.db.prepare("SELECT output FROM reference WHERE key = ?").get(key) as { output: string } | undefined;
    return r ? JSON.parse(r.output) : null;
  }

  putReference(key: string, output: unknown): void {
    this.db.prepare("INSERT OR REPLACE INTO reference VALUES (?, ?, ?)").run(key, JSON.stringify(output), Date.now());
  }

  addOutcome(requestId: string, o: Outcome): void {
    this.db.prepare("INSERT OR REPLACE INTO outcomes VALUES (?, ?, ?)").run(requestId, o.epoch, JSON.stringify({ ...o, spentMicro: o.spentMicro.toString() }));
  }

  outcomes(fromEpoch: number, toEpoch: number): Outcome[] {
    const rows = this.db.prepare("SELECT json FROM outcomes WHERE epoch >= ? AND epoch <= ?").all(fromEpoch, toEpoch) as { json: string }[];
    return rows.map((r) => reviveOutcome(r.json));
  }

  queue(r: Report): void {
    this.db.prepare("INSERT OR IGNORE INTO reports (id, at, kind, json) VALUES (?, ?, ?, ?)").run(r.id, r.at, r.kind, JSON.stringify(r));
  }

  pending(limit = 200): Report[] {
    const rows = this.db.prepare("SELECT json FROM reports WHERE posted_at IS NULL ORDER BY at LIMIT ?").all(limit) as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as Report);
  }

  markPosted(ids: string[], at = Date.now()): void {
    const st = this.db.prepare("UPDATE reports SET posted_at = ? WHERE id = ?");
    for (const id of ids) st.run(at, id);
  }

  reports(kind?: Report["kind"]): Report[] {
    const rows = (kind ? this.db.prepare("SELECT json FROM reports WHERE kind = ? ORDER BY at").all(kind) : this.db.prepare("SELECT json FROM reports ORDER BY at").all()) as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as Report);
  }

  addDifr(r: DifrRow): void {
    this.db.prepare("INSERT OR REPLACE INTO difr VALUES (?, ?, ?, ?, ?, ?)").run(r.requestId, r.at, r.provider, r.manifestRoot, r.key, JSON.stringify(r));
  }

  difr(provider: string, manifestRoot: string, sinceMs: number): DifrRow[] {
    const rows = this.db.prepare("SELECT json FROM difr WHERE provider = ? AND manifest_root = ? AND at >= ? ORDER BY at").all(provider, manifestRoot, sinceMs) as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as DifrRow);
  }

  calibration(key: string): Calibration | null {
    const v = this.get(`difr.calibration.${key}`);
    return v ? (JSON.parse(v) as Calibration) : null;
  }

  putCalibration(c: Calibration): void {
    this.set(`difr.calibration.${c.key}`, JSON.stringify(c));
  }

  /** One organic request's developer share (micro-USDC), booked at ingest. */
  addUsage(requestId: string, epoch: number, manifestRoot: string, buyer: string, shareMicro: bigint): void {
    this.db.prepare("INSERT OR REPLACE INTO usage VALUES (?, ?, ?, ?, ?)").run(requestId, epoch, manifestRoot, buyer, shareMicro.toString());
  }

  usageRows(epoch: number): { requestId: string; manifestRoot: string; buyer: string; shareMicro: bigint }[] {
    const rows = this.db.prepare("SELECT request_id, manifest_root, buyer, share FROM usage WHERE epoch = ?").all(epoch) as { request_id: string; manifest_root: string; buyer: string; share: string }[];
    return rows.map((r) => ({ requestId: r.request_id, manifestRoot: r.manifest_root, buyer: r.buyer, shareMicro: BigInt(r.share) }));
  }
}
