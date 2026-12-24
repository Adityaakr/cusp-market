/** The gateway's HTTP edge: bounded bodies, CORS and security headers, secret comparison, client addresses, caches. */
import { z } from "zod";

import { ApiError, badRequest } from "./errors";

/** Largest body of every route except chat and the verifier's reports. */
export const SMALL_BODY_BYTES = 16 * 1024;

/**
 * Read a body, stopping as soon as it passes `max` bytes. `content-length` alone is not enough: a chunked request has
 * none, and a client can lie.
 */
export async function readBody(req: Request, max: number): Promise<string> {
  const tooLarge = () => new ApiError(413, "invalid_request_error", "body_too_large", `request body is over ${max >= 1_000_000 ? `${max / 1_000_000} MB` : `${max / 1024} KB`}`);
  if (Number(req.headers.get("content-length") ?? 0) > max) throw tooLarge();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    out += decoder.decode(value, { stream: true });
  }
}

/** The first problem in words, without echoing the value back. */
export function issueText(e: z.ZodError): string {
  const i = e.issues[0];
  return i ? `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`.slice(0, 300) : "invalid value";
}

/** Read and check a small JSON body. An empty body counts as `{}`. */
export async function readJson<T extends z.ZodType>(req: Request, schema: T, code = "invalid_body"): Promise<z.output<T>> {
  const text = await readBody(req, SMALL_BODY_BYTES);
  let raw: unknown = {};
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw badRequest("invalid_json", "body is not valid JSON");
    }
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw badRequest(code, issueText(r.error));
  return r.data;
}

/** Is this the bearer secret? Compares hashes, so neither the length nor a common prefix shows in the timing. */
export async function bearerIs(header: string | null | undefined, secret: string | undefined): Promise<boolean> {
  if (!secret || !header?.startsWith("Bearer ")) return false;
  const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([digest(header.slice(7)), digest(secret)]);
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

/**
 * The network a client is on, for limits: its IPv4 address, or the /64 of its IPv6 address, because one IPv6 customer
 * holds at least a /64 and could otherwise use a new address for every request.
 */
export function clientNetwork(ip: string): string {
  if (!ip.includes(":")) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  const [head = "", tail] = ip.toLowerCase().split("%")[0]!.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** A Map with a size limit and a lifetime per entry; the oldest entry goes first. */
export class BoundedCache<V> {
  private readonly m = new Map<string, { v: V; until: number }>();
  constructor(private readonly max: number) {}

  get(k: string, now = Date.now()): V | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.until > now) return e.v;
    this.m.delete(k);
    return undefined;
  }

  set(k: string, v: V, ttlMs: number, now = Date.now()): void {
    this.m.delete(k);
    if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value!);
    this.m.set(k, { v, until: now + ttlMs });
  }

  clear(): void {
    this.m.clear();
  }

  get size(): number {
    return this.m.size;
  }
}

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
/** Routes that act on an account: only CUSP's own pages may call them from a browser. */
const ACCOUNT_ROUTES = /^\/v1\/(auth|keys|account|credits)(\/|$)/;
/** Routes no browser page has a reason to call. */
const MACHINE_ROUTES = /^\/v1\/(admin|verifier)(\/|$)/;

/** What `access-control-allow-origin` says for this path and Origin; null leaves the header out. */
export function allowedOrigin(path: string, origin: string | null | undefined, listed: string | undefined): string | null {
  if (MACHINE_ROUTES.test(path)) return null;
  if (!ACCOUNT_ROUTES.test(path)) return "*";
  if (!origin) return null;
  const list = (listed ?? "").split(",").map((x) => x.trim().replace(/\/$/, "")).filter(Boolean);
  return LOCAL.test(origin) || list.includes(origin) ? origin : null;
}

export const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
};
/** JSON and event streams load nothing. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

/** The playground with a fresh script nonce, and the policy that lets only that script run. */
export function playgroundPage(html: string): { html: string; csp: string } {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  return {
    html: html.replace("<script>", `<script nonce="${nonce}">`),
    csp: [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      "style-src 'unsafe-inline' https://api.fontshare.com https://fonts.googleapis.com",
      "font-src https://cdn.fontshare.com https://fonts.gstatic.com",
      "img-src 'self' data:",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
  };
}
