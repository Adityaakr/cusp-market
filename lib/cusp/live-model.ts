/**
 * The model a code example uses: one that is live right now, so a copied snippet works. The catalogue lists models no
 * node serves at the moment (0 endpoints); an example never starts from one of those, nor from a community model, which
 * only one provider serves.
 */
import type { ApiModel } from "./api-types";

/** Live on the network when nothing better is known (the house node serves it). */
export const LIVE_FALLBACK_MODEL = "google/gemma-4-26b-a4b-it";

type Row = Pick<ApiModel, "id" | "cusp">;

/** Expected milliseconds to a 200-token answer from the fastest live endpoint; Infinity before one is measured. */
export function answerMs(m: Row): number {
  const s = m.cusp?.speed;
  return s && s.tps_p50 > 0 ? (s.ttft_p50_ms ?? 0) + 200_000 / s.tps_p50 : Infinity;
}

/** Models a request can use now; `cusp/auto` is no model. */
export const liveModels = <T extends Row>(models: readonly T[] | null | undefined): T[] => (models ?? []).filter((m) => !m.cusp?.auto && (m.cusp?.endpoints ?? 0) > 0);

/**
 * The live model an example should start from: one that answers at once before one that thinks first, then the fastest
 * by its measured first token and speed, then the most endpoints, then catalogue order. Else the fallback.
 */
export function pickLiveModel(models: readonly Row[] | null | undefined, opts: { except?: string } = {}): string {
  const thinks = (m: Row) => Number(!!m.cusp?.supports?.reasoning);
  const byTime = (a: Row, b: Row) => {
    const [x, y] = [answerMs(a), answerMs(b)];
    return x === y ? 0 : x - y;
  };
  const ranked = spareModels(models)
    .filter((m) => m.id !== opts.except)
    .sort((a, b) => thinks(a) - thinks(b) || byTime(a, b) || b.cusp.endpoints - a.cusp.endpoints);
  return ranked[0]?.id ?? LIVE_FALLBACK_MODEL;
}

/** Models that may stand in for another: the gateway never falls back to a community model. */
export const spareModels = <T extends Row>(models: readonly T[] | null | undefined): T[] => liveModels(models).filter((m) => !m.cusp.community);

export function isLive(models: readonly Row[] | null | undefined, id: string): boolean {
  return (models ?? []).some((m) => m.id === id && (m.cusp?.endpoints ?? 0) > 0);
}
