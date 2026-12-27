/**
 * Install, start and pull with Ollama, the default engine for machines with nothing running. Every step uses
 * Ollama's own installer or HTTP API (https://docs.ollama.com/api), never a copy of it.
 */
import { spawn } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { join } from "node:path";

import type { Fetch } from "./engines";
import type { Hardware } from "./hardware";
import { run, type Run } from "./hardware";

export const OLLAMA_URL = process.env.OLLAMA_HOST ? normalizeHost(process.env.OLLAMA_HOST) : "http://127.0.0.1:11434";

/** `OLLAMA_HOST` may be `0.0.0.0:11434`, `host:port` or a URL. */
export function normalizeHost(h: string): string {
  let s = h.trim();
  if (!/^https?:\/\//.test(s)) s = `http://${s}`;
  return s.replace(/\/+$/, "").replace("://0.0.0.0", "://127.0.0.1");
}

export interface InstallPlan {
  /** Human description shown before asking. */
  describe: string;
  /** Commands run in order, each with the terminal attached (the Linux script asks for sudo itself). */
  commands: { cmd: string; args: string[] }[];
  /** True when the plan leaves Ollama running as a service; otherwise quickstart starts `ollama serve`. */
  startsService: boolean;
}

export async function ollamaInstalled(r: Run = run): Promise<boolean> {
  return (await r("ollama", ["--version"])) !== null;
}

export async function installPlan(h: Hardware, r: Run = run): Promise<InstallPlan | null> {
  // Termux on Android: its own package (no sudo, no systemd); quickstart starts `ollama serve` itself.
  if (h.phone?.termux) {
    return {
      describe: "Termux's package: `pkg install ollama` (no sudo; it runs while Termux is open).",
      commands: [{ cmd: "pkg", args: ["install", "-y", "ollama"] }],
      startsService: false,
    };
  }
  if (h.phone) return null;
  if (h.os === "linux") {
    return {
      describe: "Ollama's official Linux installer (https://ollama.com/install.sh). It asks for sudo and sets up an `ollama` systemd service when systemd is present.",
      commands: [{ cmd: "sh", args: ["-c", "curl -fsSL https://ollama.com/install.sh | sh"] }],
      startsService: true,
    };
  }
  if (h.os === "macos") {
    if ((await r("brew", ["--version"])) !== null) {
      return {
        describe: "Homebrew: `brew install ollama`, then `brew services start ollama` so it starts at login.",
        commands: [
          { cmd: "brew", args: ["install", "ollama"] },
          { cmd: "brew", args: ["services", "start", "ollama"] },
        ],
        startsService: true,
      };
    }
    return {
      describe: "the Ollama app from https://ollama.com/download/Ollama-darwin.zip into ~/Applications, then open it (it adds the `ollama` command and starts at login).",
      commands: [
        {
          cmd: "sh",
          args: [
            "-c",
            'set -e; t="$(mktemp -d)"; curl -fsSL -o "$t/Ollama.zip" https://ollama.com/download/Ollama-darwin.zip; mkdir -p "$HOME/Applications"; ditto -xk "$t/Ollama.zip" "$HOME/Applications"; rm -rf "$t"; open -a "$HOME/Applications/Ollama.app"',
          ],
        },
      ],
      startsService: true,
    };
  }
  return null;
}

export function runAttached(cmd: string, args: string[], env: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { stdio: "inherit", env: { ...process.env, ...env } });
    c.on("error", () => resolve(127));
    c.on("exit", (code) => resolve(code ?? 1));
  });
}

/**
 * `ollama create <name>` from a local GGUF file: Ollama copies it into its store; nothing is downloaded or loaded.
 * `from` may also be a model Ollama already has, which copies nothing. `numCtx` sets the context it is loaded with.
 */
export async function ollamaCreate(name: string, from: string, numCtx?: number, url?: string): Promise<boolean> {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "cusp-modelfile-"));
  const file = join(dir, "Modelfile");
  writeFileSync(file, `FROM ${from}\n${numCtx ? `PARAMETER num_ctx ${numCtx}\n` : ""}`);
  try {
    return (await runAttached("ollama", ["create", name, "-f", file], url ? { OLLAMA_HOST: url } : {})) === 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Remove a model from Ollama's store. Weights another model shares stay. */
export async function ollamaRemove(name: string, fetchFn: Fetch = fetch, url = OLLAMA_URL): Promise<void> {
  await fetchFn(`${url}/api/delete`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
}

export interface OllamaShow {
  /** The weights file: Ollama names it by its own sha256. */
  file: string | null;
  digest: string | null;
  info: Record<string, unknown>;
  tools: boolean;
  thinking: boolean;
  quantization: string | null;
}

export async function ollamaShow(name: string, fetchFn: Fetch = fetch, url = OLLAMA_URL): Promise<OllamaShow | null> {
  const r = await fetchFn(`${url}/api/show`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!r?.ok) return null;
  const j = (await r.json()) as { modelfile?: string; model_info?: Record<string, unknown>; capabilities?: string[]; details?: { quantization_level?: string } };
  const file = /^FROM\s+(\/.+|[A-Za-z]:\\.+)$/m.exec(j.modelfile ?? "")?.[1]?.trim() ?? null;
  return { file, digest: /sha256[-:]([0-9a-f]{64})$/.exec(file ?? "")?.[1] ?? null, info: j.model_info ?? {}, tools: !!j.capabilities?.includes("tools"), thinking: !!j.capabilities?.includes("thinking"), quantization: j.details?.quantization_level ?? null };
}

/** The memory a loaded model takes, as Ollama reports it, in MiB. */
export async function ollamaLoadedMiB(name: string, fetchFn: Fetch = fetch, url = OLLAMA_URL): Promise<number | null> {
  const r = await fetchFn(`${url}/api/ps`, { signal: AbortSignal.timeout(5_000) }).catch(() => null);
  if (!r?.ok) return null;
  const size = ((await r.json()) as { models?: { name?: string; size?: number }[] }).models?.find((m) => m.name === name)?.size;
  return size ? Math.round(size / 1024 ** 2) : null;
}

export async function ollamaUp(fetchFn: Fetch = fetch, url = OLLAMA_URL): Promise<string | null> {
  try {
    const r = await fetchFn(`${url}/api/version`, { signal: AbortSignal.timeout(1_500) });
    if (!r.ok) return null;
    return ((await r.json()) as { version?: string }).version ?? "unknown";
  } catch {
    return null;
  }
}

/** Start `ollama serve` in the background, logging under the node home, and wait until it answers. */
export async function startOllama(logDir: string, fetchFn: Fetch = fetch, url = OLLAMA_URL, waitMs = 30_000): Promise<boolean> {
  if (await ollamaUp(fetchFn, url)) return true;
  mkdirSync(logDir, { recursive: true });
  const log = openSync(join(logDir, "ollama.log"), "a");
  const child = spawn("ollama", ["serve"], { detached: true, stdio: ["ignore", log, log] });
  child.on("error", () => {});
  child.unref();
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    if (await ollamaUp(fetchFn, url)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

export interface PullProgress {
  status: string;
  completed?: number;
  total?: number;
}

/** Pull a model through `POST /api/pull`, reporting progress from the NDJSON stream. Resolves on `success`. */
export async function pullModel(tag: string, onProgress: (p: PullProgress) => void, fetchFn: Fetch = fetch, url = OLLAMA_URL): Promise<void> {
  const r = await fetchFn(`${url}/api/pull`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: tag, stream: true }) });
  if (!r.ok || !r.body) throw new Error(`ollama pull ${tag}: HTTP ${r.status}`);
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let last: PullProgress | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const p = JSON.parse(line) as PullProgress & { error?: string };
      if (p.error) throw new Error(`ollama pull ${tag}: ${p.error}`);
      last = p;
      onProgress(p);
    }
    if (done) break;
  }
  if (last?.status !== "success") throw new Error(`ollama pull ${tag}: stream ended at "${last?.status ?? "nothing"}"`);
}

/** `pulling 3f2a…  1.2 GB / 5.2 GB  23%` for a terminal status line. */
export function formatProgress(p: PullProgress): string {
  if (!p.total) return p.status;
  const g = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
  const done = p.completed ?? 0;
  return `${p.status.replace(/^pulling ([0-9a-f]{12})[0-9a-f]*/, "pulling $1")}  ${g(done)} / ${g(p.total)}  ${Math.floor((100 * done) / p.total)}%`;
}
