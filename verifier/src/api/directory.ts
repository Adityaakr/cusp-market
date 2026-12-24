/**
 * Endpoints to verify, read from the gateway's public catalogue (`GET /v1/models/{author}/{slug}/endpoints?all=1`,
 * docs/spec.md section 10). Offer terms come from the endpoint's `offer` object when the api provides one; until then
 * they are derived from the provider price shown (USDC per 1M tokens) and the devnet fee constants (section 3).
 */
import type { GatewayClient } from "./client";
import type { OfferTerms } from "./contract";
import type { EndpointInfo } from "../verifier";

export const DEVNET_FEES = { feeBps: 200, devShareBps: 100, royaltyBps: 0 };

interface EndpointView {
  provider: string;
  node: string;
  model: string;
  manifest_root: string;
  supports?: { tools?: boolean; json?: boolean; reasoning?: boolean };
  status: string;
  routable: boolean;
  connected: boolean;
  capacity: number;
  pricing: { provider_prompt: string; provider_completion: string; cached: string } | null;
  offer?: { price_in: string; price_out: string; price_cached: string; version: number; fee_bps?: number; dev_share_bps?: number; royalty_bps?: number };
}

const micro = (usdc: string) => BigInt(Math.round(Number(usdc) * 1e6));

export function offerOf(e: EndpointView): OfferTerms {
  if (e.offer) {
    return { priceIn: e.offer.price_in, priceOut: e.offer.price_out, priceCached: e.offer.price_cached, version: e.offer.version, feeBps: e.offer.fee_bps ?? DEVNET_FEES.feeBps, devShareBps: e.offer.dev_share_bps ?? DEVNET_FEES.devShareBps, royaltyBps: e.offer.royalty_bps ?? DEVNET_FEES.royaltyBps };
  }
  if (!e.pricing) return { priceIn: "0", priceOut: "0", priceCached: "0", version: 0, ...DEVNET_FEES };
  const k = 10_000n + BigInt(DEVNET_FEES.feeBps + DEVNET_FEES.devShareBps + DEVNET_FEES.royaltyBps);
  return { priceIn: micro(e.pricing.provider_prompt).toString(), priceOut: micro(e.pricing.provider_completion).toString(), priceCached: ((micro(e.pricing.cached) * 10_000n) / k).toString(), version: 0, ...DEVNET_FEES };
}

export async function endpointsFromApi(gateway: GatewayClient, model: string): Promise<EndpointInfo[]> {
  const res = await gateway.getJson<{ model: string; data: EndpointView[] }>(`/v1/models/${model}/endpoints?all=1`);
  return res.data.map((e) => ({
    provider: e.provider,
    model: res.model,
    manifestRoot: e.manifest_root,
    signer: e.node,
    supports: { tools: !!e.supports?.tools, json: !!e.supports?.json, reasoning: !!e.supports?.reasoning },
    offer: offerOf(e),
    capacity: e.capacity,
    connected: e.connected,
    status: e.status,
  }));
}
