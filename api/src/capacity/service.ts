/** The capacity plan's D1 side: read demand and supply, store the plan, and keep the warm pool warm. */
import { CATALOG } from "../catalog/models";
import { STALE_MS } from "../directory/endpoints";
import type { Env } from "../env";
import { keepWarm } from "./keep-warm";
import { median, planCapacity, readyInSecs, type CapacityPlan, type Load } from "./plan";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const RECENT_MS = 10 * MIN;
/** How far ahead to look on earlier days; longer than a large model takes to download and load. */
const LOOK_AHEAD_MS = 45 * MIN;
/** Outlives two missed cron runs (every 5 minutes). */
const WARM_FOR_MS = 15 * MIN;
/** The free plan allows 50 subrequests per invocation; leave most of them for the rest of the cron. */
const MAX_WARM_FRAMES = 20;

type LoadRow = { model: string; n: number; busy: number | null };
interface NodeRow {
  model: string;
  signer: string;
  capacity: number;
  phase: string;
  cold_start_ms: number | null;
  engine: string | null;
}

export type StoredPlan = CapacityPlan & { model: string; updatedAt: number };

/** Count a request that found no ready provider with room. */
export async function recordShed(db: D1Database, model: string, now = Date.now()): Promise<void> {
  await db.prepare("INSERT INTO capacity_shed (model, minute, n) VALUES (?, ?, 1) ON CONFLICT (model, minute) DO UPDATE SET n = n + 1").bind(model, Math.floor(now / MIN)).run();
}

/** Seconds until a node that is loading `model` should be ready, or null when none is. */
export async function loadingEta(db: D1Database, model: string, now = Date.now()): Promise<number | null> {
  const { results } = await db.prepare("SELECT phase, phase_since, cold_start_ms FROM endpoints WHERE model = ? AND connected = 1 AND last_seen > ? AND status IN ('active', 'probation')").bind(model, now - STALE_MS).all<{ phase: string; phase_since: number | null; cold_start_ms: number | null }>();
  const known = results.flatMap((r) => (r.cold_start_ms ? [r.cold_start_ms] : []));
  return readyInSecs(results.filter((r) => r.phase === "loading").map((r) => ({ since: r.phase_since, coldStartMs: r.cold_start_ms })), median(known), now);
}

export async function updateCapacity(env: Env, now = Date.now()): Promise<StoredPlan[]> {
  const db = env.DB;
  const loads = (from: number, to: number) => db.prepare("SELECT model, COUNT(*) AS n, SUM(latency_ms) AS busy FROM requests WHERE created_at >= ? AND created_at < ? AND traffic IS NOT 'warm' GROUP BY model").bind(from, to);
  const recentMinute = Math.floor((now - RECENT_MS) / MIN);
  const [recent, yesterday, lastWeek, day, shed, nodes, prev] = await db.batch<unknown>([
    loads(now - RECENT_MS, now),
    loads(now - DAY, now - DAY + LOOK_AHEAD_MS),
    loads(now - 7 * DAY, now - 7 * DAY + LOOK_AHEAD_MS),
    loads(now - DAY, now),
    db.prepare("SELECT model, SUM(n) AS n FROM capacity_shed WHERE minute >= ? GROUP BY model").bind(recentMinute),
    db.prepare("SELECT model, signer, capacity, phase, cold_start_ms, engine FROM endpoints WHERE connected = 1 AND last_seen > ? AND status IN ('active', 'probation') AND (routable = 1 OR phase = 'loading')").bind(now - STALE_MS),
    db.prepare("SELECT model, desired_nodes, raised_at FROM capacity_plan"),
  ]);
  const load = (r: D1Result<unknown> | undefined, model: string, windowMs: number): Load => {
    const row = (r!.results as LoadRow[]).find((x) => x.model === model);
    return { requests: row?.n ?? 0, busyMs: row?.busy ?? 0, windowMs };
  };

  const plans: StoredPlan[] = [];
  const stmts: D1PreparedStatement[] = [db.prepare("DELETE FROM capacity_shed WHERE minute < ?").bind(recentMinute - 60)];
  const warm: { signer: string; model: string }[] = [];
  const pool: { signer: string; model: string }[] = [];
  for (const { id: model } of CATALOG) {
    const mine = (nodes!.results as NodeRow[]).filter((n) => n.model === model);
    const ready = mine.filter((n) => n.phase === "ready");
    const was = (prev!.results as { model: string; desired_nodes: number; raised_at: number }[]).find((p) => p.model === model);
    // A model with no node, no plan yet and no request in the windows read above has nothing to plan: skip it, so a
    // large catalogue does not write a row per model every 5 minutes. Its first node or request brings it in.
    const seen = [recent, yesterday, lastWeek, day, shed].some((r) => (r!.results as { model: string }[]).some((x) => x.model === model));
    if (!mine.length && !was && !seen) continue;
    const plan = planCapacity({
      recent: load(recent, model, RECENT_MS),
      shed: (shed!.results as { model: string; n: number }[]).find((s) => s.model === model)?.n ?? 0,
      history: [load(yesterday, model, LOOK_AHEAD_MS), load(lastWeek, model, LOOK_AHEAD_MS)],
      requests24h: load(day, model, DAY).requests,
      ready: ready.map((n) => n.capacity),
      loading: mine.filter((n) => n.phase === "loading").map((n) => n.capacity),
      coldStartsMs: mine.flatMap((n) => (n.cold_start_ms ? [n.cold_start_ms] : [])),
      previous: was ? { desiredNodes: was.desired_nodes, raisedAt: was.raised_at } : null,
      now,
    });
    // `raised_at` restarts whenever the load itself still asks for this many nodes; while holding, it keeps running down.
    const raisedAt = plan.reason === "holding" ? was!.raised_at : now;
    plans.push({ model, ...plan, updatedAt: now });
    stmts.push(
      db.prepare("INSERT INTO capacity_plan (model, desired_nodes, raised_at, plan, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (model) DO UPDATE SET desired_nodes = ?2, raised_at = ?3, plan = ?4, updated_at = ?5").bind(model, plan.desiredNodes, raisedAt, JSON.stringify(plan), now),
    );
    // A model with a node ready keeps one answering quickly even after a day without requests.
    for (const n of ready.slice(0, Math.max(1, plan.desiredNodes))) pool.push({ signer: n.signer, model });
    // Only Ollama unloads an idle model; the other engines hold theirs for as long as they run.
    for (const n of ready.filter((x) => x.engine === "ollama").slice(0, plan.desiredNodes)) warm.push({ signer: n.signer, model });
  }
  await db.batch(stmts);
  await Promise.allSettled(
    warm.slice(0, MAX_WARM_FRAMES).map((w) =>
      env.PROVIDERS.get(env.PROVIDERS.idFromName(w.signer)).fetch(`https://provider/warm?signer=${w.signer}`, { method: "POST", body: JSON.stringify({ model: w.model, until: now + WARM_FOR_MS }) }),
    ),
  );
  await keepWarm(env, pool, now).catch((e: unknown) => console.log(`keep warm: ${String(e)}`));
  return plans;
}

export async function readPlans(db: D1Database): Promise<StoredPlan[]> {
  const { results } = await db.prepare("SELECT model, plan, updated_at FROM capacity_plan ORDER BY model").all<{ model: string; plan: string; updated_at: number }>();
  return results.map((r) => ({ model: r.model, ...(JSON.parse(r.plan) as CapacityPlan), updatedAt: r.updated_at }));
}

/** The public shape (`GET /v1/capacity`). `desired_nodes` is network-wide: an autoscaler that reads it needs its own maximum. */
export function planView(p: StoredPlan) {
  return {
    model: p.model,
    desired_nodes: p.desiredNodes,
    ready_nodes: p.readyNodes,
    loading_nodes: p.loadingNodes,
    shortfall_nodes: p.shortfallNodes,
    ready_slots: p.readySlots,
    target_slots: p.targetSlots,
    expected_concurrency: p.expectedConcurrency,
    cold_start_p50_ms: p.coldStartP50Ms,
    reason: p.reason,
    updated_at: p.updatedAt,
  };
}
