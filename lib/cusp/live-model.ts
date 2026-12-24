/**
 * The model copy-paste examples use: one that is being served right now. A model whose providers are all offline
 * answers "no provider can serve it", so examples pick from the live catalogue at render time.
 */
import type { ApiModel } from "./api-types";

/** Live on the network when nothing better is known (the house node serves it). */
export const LIVE_FALLBACK_MODEL = "google/gemma-4-26b-a4b-it";

/**
 * The live model an example should use: one that answers at once (it does not think first) before one that thinks,
 * then the most live endpoints, then catalogue order. `cusp/auto` is no model. Else the fallback.
 */
export function pickLiveModel(models: readonly Pick<ApiModel, "id" | "cusp">[] | null | undefined, opts: { except?: string } = {}): string {
  let best: { id: string; rank: number } | null = null;
  for (const m of models ?? []) {
    if (m.id === opts.except || m.cusp?.auto) continue;
    const n = m.cusp?.endpoints ?? 0;
    const rank = (m.cusp?.supports?.reasoning ? 0 : 1_000_000) + n;
    if (n > 0 && (!best || rank > best.rank)) best = { id: m.id, rank };
  }
  return best?.id ?? LIVE_FALLBACK_MODEL;
}

/** Whether a model has a live endpoint now. */
export function isLive(models: readonly Pick<ApiModel, "id" | "cusp">[] | null | undefined, id: string): boolean {
  return (models ?? []).some((m) => m.id === id && (m.cusp?.endpoints ?? 0) > 0);
}
