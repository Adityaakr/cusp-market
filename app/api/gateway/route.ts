/** GET /api/gateway: the gateway's receipt-signing key and mode. */
import { gatewayInfo } from "@/lib/cusp/gateway";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(gatewayInfo());
}
