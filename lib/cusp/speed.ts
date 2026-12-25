/**
 * The network's speed figures as the pages show them: the fastest route's median time to first token, which model and
 * provider that is, and the whole network's median beside it. Every figure keeps its window and its request count, so
 * a page never shows one without saying what it is over.
 */
import type { ApiFirstToken, SpeedWindow } from "./api-types";

/** Above this a first token is slow: the figure turns from the brand's green to the signal red. */
export const SLOW_FIRST_TOKEN_MS = 1000;

export const windowLabel = (w: SpeedWindow): string => (w === "24h" ? "last 24 hours" : w === "7d" ? "last 7 days" : "all time");
export const windowShort = (w: SpeedWindow): string => (w === "24h" ? "24h" : w === "7d" ? "7 days" : "all time");

export interface SpeedFigure {
  ms: number;
  n: number;
  /** What the figure is, exactly: "Fastest route, median first token". */
  title: string;
  /** "last 7 days", and "7 days" where space is short. */
  window: string;
  windowShort: string;
  /** "GPT-OSS 20B on cusp-cloud"; null when the figure is the whole network's. */
  route: string | null;
  slow: boolean;
  /** The figure in full, with the whole network's median beside it, for a tooltip. */
  detail: string;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const requests = (n: number) => `${fmt(n)} ${n === 1 ? "request" : "requests"}`;
const BASIS = "Timed at the provider, from receiving a request to its first token. CUSP’s own checks are left out.";

/** The figure to lead with: the fastest route serving now, else the whole network. Null when nothing was measured. */
export function speedFigure(s: Partial<ApiFirstToken> | null | undefined, modelName: (id: string) => string = (id) => id): SpeedFigure | null {
  const net = s?.network && s.network.p50_ms !== null ? { ...s.network, p50_ms: Math.round(s.network.p50_ms) } : null;
  const whole = net ? `Whole network: median ${fmt(net.p50_ms)} ms over ${requests(net.n)}, ${windowLabel(net.window)}.` : null;
  const f = s?.fastest_route;
  if (f) {
    const ms = Math.round(f.p50_ms);
    const route = `${modelName(f.model)} on ${f.name}`;
    return {
      ms, n: f.n, title: "Fastest route, median first token", window: windowLabel(f.window), windowShort: windowShort(f.window), route, slow: ms > SLOW_FIRST_TOKEN_MS,
      detail: [`${route}: median ${fmt(ms)} ms over ${requests(f.n)}, ${windowLabel(f.window)}.`, whole, BASIS].filter(Boolean).join(" "),
    };
  }
  if (!net) return null;
  return { ms: net.p50_ms, n: net.n, title: "Network median first token", window: windowLabel(net.window), windowShort: windowShort(net.window), route: null, slow: net.p50_ms > SLOW_FIRST_TOKEN_MS, detail: `${whole} ${BASIS}` };
}
