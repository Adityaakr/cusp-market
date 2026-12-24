/**
 * How many warm nodes a model needs (docs/spec.md section 5, "Warm capacity"). Pure, so it is unit tested without
 * Workers.
 *
 * A node takes minutes to load a large model, longer than most bursts last, so capacity has to be ready before the
 * burst. The plan therefore covers two loads and takes the larger: what is running now, counting requests that were
 * turned away, and what ran at the same time yesterday and a week ago, looking ahead past the time a node takes to load.
 */

/** Traffic of one model over a window. */
export interface Load {
  requests: number;
  /** Sum of request latencies. Divided by the window length it is the mean number in flight (Little's law). */
  busyMs: number;
  windowMs: number;
}

export interface CapacityInput {
  recent: Load;
  /** Requests turned away in the recent window because no ready provider had room. */
  shed: number;
  /** The same clock window, looking ahead, on earlier days. */
  history: Load[];
  requests24h: number;
  /** Capacity of each ready and each loading node that may take paid traffic. */
  ready: number[];
  loading: number[];
  /** Measured cold starts of the model's nodes. */
  coldStartsMs: number[];
  previous: { desiredNodes: number; raisedAt: number } | null;
  now: number;
}

export interface CapacityPlan {
  /** Requests expected in flight at the busier of now and the look-ahead window. */
  expectedConcurrency: number;
  /** Slots that covers, with room for ordinary fluctuation. */
  targetSlots: number;
  desiredNodes: number;
  readyNodes: number;
  readySlots: number;
  loadingNodes: number;
  /** Nodes to add beyond those already loading. */
  shortfallNodes: number;
  coldStartP50Ms: number | null;
  reason: "idle" | "warm_floor" | "current_load" | "expected_peak" | "holding";
}

/** Requests a day that make a model popular enough for a second warm node. */
export const POPULAR_REQUESTS_24H = 200;
/** Share of a node's slots to plan for, so queues stay short. */
export const TARGET_UTILISATION = 0.8;
/** Keep a raised target this long, so a short lull does not unload what the next minute needs. */
export const HOLD_MS = 15 * 60_000;
/** Assumed until a model has requests or nodes of its own to measure. */
const DEFAULT_LATENCY_MS = 8_000;
const DEFAULT_NODE_SLOTS = 8;

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i]! : (s[i - 1]! + s[i]!) / 2;
}

const inFlight = (l: Load) => (l.windowMs > 0 ? l.busyMs / l.windowMs : 0);

/** Slots that hold a load averaging `x` in flight about 98% of the time, taking arrivals as Poisson. */
export const slotsFor = (x: number): number => (x > 0 ? Math.ceil(x + 2 * Math.sqrt(x)) : 0);

export function planCapacity(i: CapacityInput): CapacityPlan {
  const latency = i.recent.requests > 0 ? i.recent.busyMs / i.recent.requests : DEFAULT_LATENCY_MS;
  const current = inFlight({ ...i.recent, busyMs: i.recent.busyMs + i.shed * latency });
  const expected = Math.max(0, ...i.history.map(inFlight));
  const x = Math.max(current, expected);
  const targetSlots = slotsFor(x);

  const perNode = Math.max(1, median(i.ready.length ? i.ready : i.loading) ?? DEFAULT_NODE_SLOTS);
  const forLoad = Math.ceil(targetSlots / (perNode * TARGET_UTILISATION));
  const wanted = i.requests24h + i.shed > 0 || expected > 0;
  const floor = i.requests24h >= POPULAR_REQUESTS_24H ? 2 : wanted ? 1 : 0;

  let desiredNodes = Math.max(floor, forLoad);
  let reason: CapacityPlan["reason"] = desiredNodes === 0 ? "idle" : forLoad <= floor ? "warm_floor" : expected > current ? "expected_peak" : "current_load";
  if (i.previous && desiredNodes < i.previous.desiredNodes && i.now - i.previous.raisedAt < HOLD_MS) {
    desiredNodes = i.previous.desiredNodes;
    reason = "holding";
  }
  return {
    expectedConcurrency: Math.round(x * 100) / 100,
    targetSlots,
    desiredNodes,
    readyNodes: i.ready.length,
    readySlots: i.ready.reduce((a, b) => a + b, 0),
    loadingNodes: i.loading.length,
    shortfallNodes: Math.max(0, desiredNodes - i.ready.length - i.loading.length),
    coldStartP50Ms: median(i.coldStartsMs),
    reason,
  };
}

/** Seconds until the first loading node should be ready, from its own or its peers' cold starts; null when none is loading. */
export function readyInSecs(loading: { since: number | null; coldStartMs: number | null }[], peersP50Ms: number | null, now: number): number | null {
  if (!loading.length) return null;
  const left = loading.map((l) => {
    const total = l.coldStartMs ?? peersP50Ms ?? 120_000;
    return total - (now - (l.since ?? now));
  });
  return Math.max(5, Math.ceil(Math.min(...left) / 1000));
}
