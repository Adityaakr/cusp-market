/**
 * OpenAI-compatible redemption endpoint: POST /api/gateway/v1/chat/completions
 * with a `cusp` voucher. See lib/cusp/gateway.ts.
 */
import { GatewayError, handleGatewayRequest, type GatewayRequest } from "@/lib/cusp/gateway";

export async function POST(request: Request) {
  let body: GatewayRequest;
  try {
    body = (await request.json()) as GatewayRequest;
  } catch {
    return Response.json({ error: { message: "Body must be JSON" } }, { status: 400 });
  }
  try {
    return Response.json(await handleGatewayRequest(body));
  } catch (e) {
    const status = e instanceof GatewayError ? e.status : 500;
    return Response.json({ error: { message: e instanceof Error ? e.message : "Gateway error" } }, { status });
  }
}
