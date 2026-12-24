/**
 * The model copy-paste examples use: one that is being served right now. A model whose providers are all offline
 * answers "no provider can serve it", so examples pick from the live catalogue at render time.
 */
import type { ApiModel } from "./api-types";

/** Live on the network when nothing better is known (the house node serves it). */
export const LIVE_FALLBACK_MODEL = "google/gemma-4-26b-a4b-it";

/** The model with the most live endpoints (catalogue order breaks ties; `cusp/auto` is no model), else the fallback. */
export function pickLiveModel(models: readonly Pick<ApiModel, "id" | "cusp">[] | null | undefined, opts: { except?: string } = {}): string {
  let best: { id: string; n: number } | null = null;
  for (const m of models ?? []) {
    if (m.id === opts.except || m.cusp?.auto) continue;
    const n = m.cusp?.endpoints ?? 0;
    if (n > 0 && (!best || n > best.n)) best = { id: m.id, n };
  }
  return best?.id ?? LIVE_FALLBACK_MODEL;
}

/** Whether a model has a live endpoint now. */
export function isLive(models: readonly Pick<ApiModel, "id" | "cusp">[] | null | undefined, id: string): boolean {
  return (models ?? []).some((m) => m.id === id && (m.cusp?.endpoints ?? 0) > 0);
}
