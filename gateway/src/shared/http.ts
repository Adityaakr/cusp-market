import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export type Handler = (req: IncomingMessage, body: string, url: URL) => Promise<Reply> | Reply;

export interface Reply {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

/** JSON replacer that writes bigints as strings and public keys as base58. */
export function jsonSafe(_k: string, v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (v && typeof v === "object" && "toBase58" in v && typeof (v as { toBase58: unknown }).toBase58 === "function") return (v as { toBase58(): string }).toBase58();
  return v;
}

/** A tiny router over node:http: `"METHOD /path"` keys, JSON in and out, CORS open for local apps. */
export function serve(port: number, host: string, routes: Record<string, Handler>, name: string): Promise<Server> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-expose-headers": "*" };
    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...cors, "access-control-allow-methods": "GET,POST,OPTIONS" });
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const handler = routes[`${req.method} ${url.pathname}`];
    let reply: Reply;
    try {
      reply = handler ? await handler(req, body, url) : { status: 404, json: { error: { message: `no route ${req.method} ${url.pathname}`, type: "not_found" } } };
    } catch (e) {
      reply = { status: 500, json: { error: { message: (e as Error).message, type: "internal_error" } } };
      console.error(`[${name}] ${req.method} ${url.pathname} failed:`, e);
    }
    const headers: Record<string, string> = { ...cors, ...(reply.headers ?? {}) };
    if (reply.json !== undefined) {
      headers["content-type"] = "application/json";
      res.writeHead(reply.status ?? 200, headers);
      res.end(JSON.stringify(reply.json, jsonSafe));
    } else {
      res.writeHead(reply.status ?? 200, headers);
      res.end(reply.text ?? "");
    }
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

/** Parse `--key value` flags with environment fallbacks. */
export function flags(argv = process.argv.slice(2)): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
      out[k] = v;
    }
  }
  return out;
}

export function need(f: Record<string, string>, key: string, env?: string): string {
  const v = f[key] ?? (env ? process.env[env] : undefined);
  if (!v) throw new Error(`missing --${key}${env ? ` (or ${env})` : ""}`);
  return v;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 10_000): Promise<Response> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(t);
  }
}
