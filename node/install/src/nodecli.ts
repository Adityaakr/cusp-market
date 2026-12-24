/**
 * How the installer drives the node core (`node/src`, lane N1): it runs the same `cusp-node` executable with its
 * ordinary subcommands and reads the files the core documents (node/src/home.ts), so the installer never reaches into
 * the core's internals and works the same for the single-file binary, an npm install or a source checkout.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export interface NodeCli {
  /** Executable and leading args, e.g. `["/home/u/.cusp/bin/cusp-node"]`. */
  argv: string[];
  env: Record<string, string>;
  /** Run attached to the terminal; resolves with the exit code. */
  attached(args: string[]): Promise<number>;
  /** Run captured; resolves with exit code and output. */
  captured(args: string[], timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }>;
}

/** The node directory, as node/src/home.ts resolves it. */
export function cuspHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CUSP_NODE_HOME || join(homedir(), ".cusp", "node");
}

/** The gateway base URL to pass on (node/src/cli.ts reads `--api` or `CUSP_API`). */
export function gatewayFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.CUSP_API || env.CUSP_GATEWAY_URL || undefined;
}

/**
 * Which `cusp-node` to drive: `CUSP_NODE_BIN` if set; this process itself when it is the compiled binary; the one
 * the installer put in ~/.cusp/bin; else `cusp-node` on PATH.
 */
export function resolveNodeArgv(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.CUSP_NODE_BIN) return [env.CUSP_NODE_BIN];
  const self = basename(process.execPath).replace(/\.exe$/, "");
  if (self === "cusp-node" || self.startsWith("cusp-node-")) return [process.execPath];
  const installed = join(homedir(), ".cusp", "bin", "cusp-node");
  if (existsSync(installed)) return [installed];
  return ["cusp-node"];
}

export function nodeCli(env: Record<string, string> = {}, argv = resolveNodeArgv()): NodeCli {
  const fullEnv = () => ({ ...process.env, ...env });
  return {
    argv,
    env,
    attached: (args) =>
      new Promise((resolve) => {
        const c = spawn(argv[0], [...argv.slice(1), ...args], { stdio: "inherit", env: fullEnv() });
        c.on("error", () => resolve(127));
        c.on("exit", (code) => resolve(code ?? 1));
      }),
    captured: (args, timeoutMs = 30_000) =>
      new Promise((resolve) => {
        const c = spawn(argv[0], [...argv.slice(1), ...args], { stdio: ["ignore", "pipe", "pipe"], env: fullEnv() });
        let stdout = "";
        let stderr = "";
        const t = setTimeout(() => c.kill("SIGTERM"), timeoutMs);
        c.stdout.on("data", (d) => (stdout += d));
        c.stderr.on("data", (d) => (stderr += d));
        c.on("error", (e) => {
          clearTimeout(t);
          resolve({ code: 127, stdout, stderr: String(e) });
        });
        c.on("exit", (code) => {
          clearTimeout(t);
          resolve({ code: code ?? 1, stdout, stderr });
        });
      }),
  };
}

/** Pull the first JSON object out of a command's stdout (a CLI may print a banner line before it). */
export function parseJsonOut<T>(stdout: string): T | null {
  const i = stdout.indexOf("{");
  if (i < 0) return null;
  try {
    return JSON.parse(stdout.slice(i)) as T;
  } catch {
    return null;
  }
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

/** Public key of a Solana CLI keypair file (64-byte JSON array: secret seed, then public key). */
export function keypairPublicKey(path: string): string | null {
  try {
    const a = JSON.parse(readFileSync(path, "utf8")) as number[];
    if (!Array.isArray(a) || a.length !== 64) return null;
    return base58(Uint8Array.from(a.slice(32)));
  } catch {
    return null;
  }
}

/** What quickstart needs from the node directory after `init`: config.json and the receipt key's public half. */
export interface NodeIdentity {
  api: string | null;
  provider: string | null;
  signer: string | null;
  models: string[];
  configured: boolean;
}

export function readIdentity(home: string): NodeIdentity {
  let cfg: { api?: string; provider?: string; receiptKeyPath?: string; models?: { id: string }[] } | null = null;
  try {
    cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
  } catch {
    /* not initialised */
  }
  const keyPath = cfg?.receiptKeyPath ?? join(home, "receipt-key.json");
  return {
    api: cfg?.api ?? null,
    provider: cfg?.provider ?? null,
    signer: keypairPublicKey(keyPath),
    models: (cfg?.models ?? []).map((m) => m.id),
    configured: !!cfg,
  };
}
