/**
 * `GET /v1/provider-insights`: what a provider deciding which model to serve wants to know, per catalogue model:
 * - measured speed by device class: the median of each node's output tokens per second (from the answers it served
 *   and its canary checks), grouped by the gpuClass the node reported, over nodes seen in the last 7 days;
 * - paid demand: the requests and output tokens buyers paid for in the last 7 days (CUSP's own and keep-warm traffic
 *   left out), the live nodes serving it, and the providers' lowest and median output prices (micro-USDC per 1M
 *   tokens, the provider's own price, before CUSP's fees).
 * Public and cached; it names no provider and no node.
 */
import type { EndpointRow } from "../directory/endpoints";

export const MEASURED_WINDOW_MS = 7 * 86_400_000;
export const DEMAND_WINDOW_MS = 7 * 86_400_000;

export interface DemandRow {
  model: string;
  requests: number;
  completion_tokens: number | null;
}

export interface ModelInsight {
  model: string;
  measured: { gpu_class: string; nodes: number; tps_p50: number }[];
  paid_requests_7d: number;
  paid_completion_tokens_7d: number;
  live_nodes: number;
  price_out_micro: { lowest: string; median: string } | null;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const k = Math.floor(s.length / 2);
  return s.length % 2 ? s[k]! : (s[k - 1]! + s[k]!) / 2;
};

export function providerInsights(models: string[], rows: EndpointRow[], demand: DemandRow[], now: number, staleMs: number): ModelInsight[] {
  return models.map((model) => {
    const mine = rows.filter((r) => r.model === model && r.community !== 1);
    const recent = mine.filter((r) => now - r.last_seen < MEASURED_WINDOW_MS && r.tps_p50 !== null && r.tps_p50 > 0 && r.gpu_class);
    const byClass = new Map<string, Map<string, number>>();
    for (const r of recent) {
      const nodes = byClass.get(r.gpu_class!) ?? new Map<string, number>();
      nodes.set(r.signer, r.tps_p50!);
      byClass.set(r.gpu_class!, nodes);
    }
    const live = mine.filter((r) => r.connected && r.routable && now - r.last_seen < staleMs);
    const prices = live.flatMap((r) => (r.price_out && /^\d+$/.test(r.price_out) ? [Number(r.price_out)] : []));
    const d = demand.find((x) => x.model === model);
    return {
      model,
      measured: [...byClass.entries()].map(([gpu_class, nodes]) => ({ gpu_class, nodes: nodes.size, tps_p50: Math.round(median([...nodes.values()]) * 10) / 10 })).sort((a, b) => b.nodes - a.nodes || a.gpu_class.localeCompare(b.gpu_class)),
      paid_requests_7d: d?.requests ?? 0,
      paid_completion_tokens_7d: d?.completion_tokens ?? 0,
      live_nodes: new Set(live.map((r) => r.signer)).size,
      price_out_micro: prices.length ? { lowest: String(Math.min(...prices)), median: String(Math.round(median(prices))) } : null,
    };
  });
}
