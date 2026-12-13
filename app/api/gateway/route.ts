/** GET /api/gateway: the gateway's receipt-signing key and mode. */
import { gatewayInfo, gatewayKeyPinned } from "@/lib/cusp/gateway";

export const dynamic = "force-dynamic";

export async function GET() {
  // A pinned key (CUSP_GATEWAY_SECRET) is the same everywhere, so browsers and CDNs may keep the answer. An
  // unpinned key is made per server instance, so the answer is only true of the instance that gave it.
  const cacheControl = gatewayKeyPinned() ? "public, max-age=300, stale-while-revalidate=3600" : "no-store";
  return Response.json(await gatewayInfo(), { headers: { "cache-control": cacheControl } });
}
