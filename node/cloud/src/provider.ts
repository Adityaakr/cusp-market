/** The interface every cloud implements, and the HTTP and command helpers they share. */
import type { ProviderId } from "./gpus";
import type { LaunchSpec } from "./spec";

export interface Ctx {
  fetch: typeof fetch;
  env: Record<string, string | undefined>;
  /** Run a provider's own command-line tool. */
  exec: (cmd: string, args: string[], env?: Record<string, string>) => Promise<{ code: number; stdout: string; stderr: string }>;
  sleep: (ms: number) => Promise<void>;
  /** Write a private temporary file, hand over its path, and delete it afterwards. */
  withFile: <T>(name: string, content: string, f: (path: string) => Promise<T>) => Promise<T>;
  log: (s: string) => void;
}

export interface Quote {
  /** USD per hour for the whole node, or null when the provider's API does not say. */
  usdPerHour: number | null;
  detail: string;
  /** What the provider chose (an offer, a region), passed on to `up`. */
  pick?: Record<string, unknown>;
}

/** What would be sent, for `--dry-run` and templates. */
export interface Plan {
  what: string;
  /** File name to save it under, when it is a file. */
  file?: string;
  body: string;
}

export interface Launched {
  id: string;
  detail?: string;
  usdPerHour?: number;
}

export interface CloudProvider {
  id: ProviderId;
  label: string;
  /** Where the credential comes from: an environment variable, or the tool's own login. */
  auth: { env?: string; tool?: string; how: string };
  /** Can one node span several GPUs here? */
  multiGpu: boolean;
  plan(s: LaunchSpec, q?: Quote): Plan;
  /** Read-only: live price and capacity. */
  quote(c: Ctx, s: LaunchSpec): Promise<Quote>;
  /** Costs money. */
  up(c: Ctx, s: LaunchSpec, q: Quote): Promise<Launched>;
  status(c: Ctx, id: string, r: { region?: string }): Promise<{ state: string; running: boolean }>;
  down(c: Ctx, id: string, r: { region?: string }): Promise<void>;
}

export const REDACTED = "<secret>";

export function redact(text: string, secrets: (string | undefined)[]): string {
  // JSON inside JSON escapes quotes, but our secrets hold none (spec.ts), so a plain replace catches every copy.
  return secrets.reduce<string>((t, s) => (s && s.length >= 6 ? t.split(s).join(REDACTED) : t), text);
}

/** A provider said no. `ambiguous` is true when a create may have gone through all the same. */
export class CloudError extends Error {
  readonly status: number | null;
  readonly ambiguous: boolean;

  constructor(message: string, status: number | null, ambiguous = false) {
    super(message);
    this.status = status;
    this.ambiguous = ambiguous;
  }
}

export function credential(c: Ctx, p: CloudProvider): string {
  const k = p.auth.env ? c.env[p.auth.env]?.trim() : undefined;
  if (!k) throw new CloudError(`${p.label}: set ${p.auth.env} (${p.auth.how})`, null);
  return k;
}

/** One JSON request. Never retried: a create that timed out may have worked, and a second one would bill twice. */
export async function api<T>(c: Ctx, label: string, key: string, method: string, url: string, o: { headers: Record<string, string>; body?: unknown; secrets?: string[]; timeoutMs?: number }): Promise<T> {
  let res: Response;
  try {
    res = await c.fetch(url, {
      method,
      headers: { accept: "application/json", ...(o.body === undefined ? {} : { "content-type": "application/json" }), ...o.headers },
      ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
      // A redirect could carry the key to another host.
      redirect: "error",
      signal: AbortSignal.timeout(o.timeoutMs ?? 60_000),
    });
  } catch (e) {
    throw new CloudError(`${label}: no answer to ${method} ${new URL(url).pathname}: ${redact((e as Error).message, [key, ...(o.secrets ?? [])])}`, null, method !== "GET");
  }
  const text = await res.text();
  if (!res.ok) {
    const said = redact(text, [key, ...(o.secrets ?? [])]).replace(/\s+/g, " ").slice(0, 400);
    const hint = res.status === 401 || res.status === 403 ? " (check the API key and what it may do)" : res.status === 402 ? " (add credit to your account)" : res.status === 429 ? " (rate limited; try again in a minute)" : "";
    throw new CloudError(`${label}: HTTP ${res.status}${hint}: ${said}`, res.status, res.status >= 500 && method !== "GET");
  }
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new CloudError(`${label}: the answer to ${method} ${new URL(url).pathname} is not JSON`, res.status, method !== "GET");
  }
}

/** Run a provider's tool; its own login supplies the credential. */
export async function tool(c: Ctx, label: string, cmd: string, args: string[], o: { env?: Record<string, string>; secrets?: string[]; how: string }): Promise<string> {
  const r = await c.exec(cmd, args, o.env);
  if (r.code === 127) throw new CloudError(`${label}: ${cmd} is not installed (${o.how})`, null);
  if (r.code !== 0) throw new CloudError(`${label}: ${cmd} ${args.slice(0, 3).join(" ")} failed: ${redact(r.stderr || r.stdout, o.secrets ?? []).trim().slice(-600)}`, null);
  return r.stdout;
}

export const jsonPlan = (what: string, file: string, body: unknown, s: LaunchSpec): Plan => ({ what, file, body: redact(JSON.stringify(body, null, 2), Object.values(s.secrets)) });
export const gone = (e: unknown) => e instanceof CloudError && e.status === 404;
