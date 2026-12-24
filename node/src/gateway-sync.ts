/**
 * After this machine changed the provider on chain (register, offer, stake, settle): ask the gateway to read it now
 * (`POST /v1/providers/:provider/sync`), so routing, the dashboard and the running node follow at once. The gateway
 * reads the chain itself; nothing said here is trusted. It also looks on its own every few minutes, so a failure only
 * means waiting.
 */
import type { NodeConfig } from "./config";
import type { Fetch } from "./engines/types";

export interface GatewaySync {
  registered: boolean;
  status: string | null;
  signers: string[];
  /** The active offer per model, by its version. */
  offers?: Record<string, { version: number }>;
  /** Connected nodes that were told. */
  refreshed: number;
}

/**
 * `seen` says whether the gateway's answer already shows the change: its RPC may be a slot or two behind ours, so it is
 * asked again a few times. Null when the gateway could not be asked.
 */
export async function syncGateway(cfg: Pick<NodeConfig, "api" | "provider">, seen: (s: GatewaySync) => boolean = () => true, f: Fetch = fetch, waitMs = 1500): Promise<GatewaySync | null> {
  let last: GatewaySync | null = null;
  for (let i = 0; i < 5; i++) {
    if (i) await new Promise((r) => setTimeout(r, waitMs));
    try {
      const r = await f(`${cfg.api.replace(/\/+$/, "")}/v1/providers/${encodeURIComponent(cfg.provider)}/sync`, { method: "POST", signal: AbortSignal.timeout(15_000) });
      if (!r.ok) {
        await r.body?.cancel();
        if (r.status < 500 && r.status !== 429) return last;
        continue;
      }
      last = (await r.json()) as GatewaySync;
      if (seen(last)) return last;
    } catch {
      /* try again */
    }
  }
  return last;
}

export function syncLine(s: GatewaySync | null): string {
  if (!s) return "gateway: could not be told; it reads the chain itself within 5 minutes";
  return `gateway: up to date, provider status ${s.status ?? "unregistered"}; no restart needed`;
}
