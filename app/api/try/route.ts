/**
 * The home page demo ("Try it, then check the receipt"): one real request through the CUSP gateway, paid by a
 * server-held demo key. The key never reaches the browser. Limits, all enforced here or by the gateway:
 * - the prompt is at most 400 characters, the answer at most 200 tokens, one user message, the model is cusp/auto or
 *   a live model id;
 * - requests must come from the site itself (Origin check);
 * - per IP: the Workers rate-limit binding (DEMO_LIMITER, wrangler.jsonc) plus a per-isolate window;
 * - per day: the key's daily spend cap, set when the key was made and enforced by the gateway.
 * Anything that stops a request returns JSON `{ fallback: true, reason }`, and the page shows a recent real receipt.
 * The gateway's SSE stream is passed through unchanged, so the browser checks the receipt on the exact bytes it got.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { DEMO_PROMPT_MAX, demoRequest } from "@/components/sections/home/try/request";
import { apiBase } from "@/lib/site";

type Limiter = { limit(o: { key: string }): Promise<{ success: boolean }> };
type DemoEnv = { CUSP_DEMO_KEY?: string; DEMO_LIMITER?: Limiter };

const WINDOW_MS = 10 * 60_000;
const PER_WINDOW = 12;
const seen = new Map<string, number[]>();

function allowLocal(ip: string): boolean {
  const now = Date.now();
  const hits = (seen.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (hits.length >= PER_WINDOW) {
    seen.set(ip, hits);
    return false;
  }
  hits.push(now);
  seen.set(ip, hits);
  if (seen.size > 5000) seen.clear();
  return true;
}

const fallback = (reason: string, status = 200) =>
  Response.json({ fallback: true, reason }, { status, headers: { "cache-control": "no-store" } });

function sameSite(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    const o = new URL(origin);
    const self = new URL(req.url);
    return o.host === self.host || o.hostname === "cusp.fi" || o.hostname === "localhost" || o.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

async function env(): Promise<DemoEnv> {
  try {
    return (await getCloudflareContext({ async: true })).env as DemoEnv;
  } catch {
    return {};
  }
}

export async function POST(req: Request) {
  if (!sameSite(req)) return fallback("origin", 403);

  let prompt = "";
  let model = "cusp/auto";
  try {
    const body = (await req.json()) as { prompt?: unknown; model?: unknown };
    prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (typeof body.model === "string") model = body.model;
  } catch {
    return fallback("bad_request", 400);
  }
  if (!prompt || prompt.length > DEMO_PROMPT_MAX) return fallback("bad_request", 400);
  if (!/^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(model)) return fallback("bad_request", 400);

  const e = await env();
  const key = e.CUSP_DEMO_KEY ?? process.env.CUSP_DEMO_KEY;
  if (!key) return fallback("unavailable");

  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (e.DEMO_LIMITER) {
    const r = await e.DEMO_LIMITER.limit({ key: ip }).catch(() => ({ success: true }));
    if (!r.success) return fallback("busy");
  }
  if (!allowLocal(ip)) return fallback("busy");

  let res: Response;
  try {
    res = await fetch(`${apiBase}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-cusp-client": "cusp.fi-demo" },
      body: JSON.stringify({ ...demoRequest(model, prompt), stream: true }),
    });
  } catch {
    return fallback("busy");
  }
  if (!res.ok || !res.body) {
    // 429 is the key's daily cap or the gateway's own limits; anything else is the network being busy.
    return fallback(res.status === 429 ? "cap" : "busy");
  }
  return new Response(res.body, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
}
