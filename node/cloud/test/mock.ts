/** A stand-in for provider APIs and tools: it checks each request against the documented contract and records it. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { scriptedUi } from "../../install/src/ui";
import type { Deps } from "../src/command";

export interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: any;
}
export type Reply = { status?: number; json?: unknown; text?: string } | "timeout";
export type Handler = (c: Call) => Reply | undefined;

export interface ExecCall {
  cmd: string;
  args: string[];
  env: Record<string, string>;
  /** Contents of any file handed over with withFile. */
  files: Record<string, string>;
}

export const WALLET = "4Nd1mYQZ8kq2mYw3rB3cVf5S1hN7t9pXzLrE6uJdCgAa";

export function mockDeps(o: { http?: Handler; exec?: (c: ExecCall) => { code?: number; stdout?: string; stderr?: string }; env?: Record<string, string>; answers?: string[]; wallet?: string | null } = {}) {
  const calls: Call[] = [];
  const execs: ExecCall[] = [];
  const ui = scriptedUi(o.answers ?? []);
  let files: Record<string, string> = {};
  const deps: Deps = {
    ui,
    dir: mkdtempSync(join(tmpdir(), "cusp-cloud-test-")),
    localWallet: () => (o.wallet === undefined ? WALLET : o.wallet),
    now: () => new Date("2026-12-24T00:00:00Z"),
    ctx: {
      env: { CUSP_GPU_IMAGE: "ghcr.io/example/cusp-gpu-node:0.1.0", ...o.env },
      sleep: async () => undefined,
      log: (s) => ui.say(s),
      withFile: async (name, content, f) => {
        const path = `/tmp/mock/${name}`;
        files = { ...files, [path]: content };
        return f(path);
      },
      exec: async (cmd, args, env) => {
        const c = { cmd, args, env: env ?? {}, files };
        execs.push(c);
        const r = o.exec?.(c) ?? { code: 127 };
        return { code: r.code ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
      },
      fetch: (async (url: string, init: RequestInit = {}) => {
        const c: Call = { method: init.method ?? "GET", url: String(url), headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined };
        calls.push(c);
        const r = o.http?.(c);
        if (r === "timeout") throw new Error("The operation was aborted due to timeout");
        if (!r) return new Response(JSON.stringify({ error: `mock: unexpected ${c.method} ${c.url}` }), { status: 404 });
        return new Response(r.status === 204 ? null : (r.text ?? JSON.stringify(r.json ?? {})), { status: r.status ?? 200 });
      }) as unknown as typeof fetch,
    },
  };
  return { deps, calls, execs, ui, output: () => ui.lines.join("\n") };
}

/** Fails on a field the provider would reject (Runpod and io.net answer 422 to unknown fields). */
export function onlyFields(body: Record<string, unknown>, allowed: string[], required: string[]): void {
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw new Error(`field ${k} is not in the contract`);
  for (const k of required) if (body[k] === undefined) throw new Error(`field ${k} is required`);
}
