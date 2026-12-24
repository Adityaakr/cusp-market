import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** D1 over an in-memory SQLite database with every migration applied, so the queries run against the real schema. */
export function d1(): D1Database {
  const db = new DatabaseSync(":memory:");
  const dir = join(import.meta.dirname, "../../migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  const prepare = (sql: string) => {
    let args: never[] = [];
    const s = {
      bind: (...a: unknown[]) => ((args = a as never[]), s),
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    };
    return s;
  };
  return { prepare, batch: async (l: { all(): Promise<unknown> }[]) => Promise.all(l.map((x) => x.all())) } as unknown as D1Database;
}
