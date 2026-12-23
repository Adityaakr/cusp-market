/**
 * How the installer drives the node core (`node/src`, lane N1): it runs the same `cusp-node` executable with
 * ordinary subcommands, so the installer never reaches into the node's internals and works the same whether
 * `cusp-node` is the single-file binary, an npm install or a source checkout.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export interface NodeCli {
  /** Executable and leading args, e.g. `["/home/u/.cusp/bin/cusp-node"]` or `["node", "/repo/node/src/cli.ts"]`. */
  argv: string[];
  env: Record<string, string>;
  /** Run attached to the terminal; resolves with the exit code. */
  attached(args: string[]): Promise<number>;
  /** Run captured; resolves with exit code and stdout. */
  captured(args: string[], timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }>;
}

export function cuspHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CUSP_HOME ?? join(homedir(), ".cusp", "node");
}

/**
 * Which `cusp-node` to drive: `CUSP_NODE_BIN` if set; this process itself when it is the compiled binary; the one
 * the installer put in ~/.cusp/bin; else `cusp-node` on PATH.
 */
export function resolveNodeArgv(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.CUSP_NODE_BIN) return env.CUSP_NODE_BIN.split(" ").filter(Boolean);
  const self = basename(process.execPath).replace(/\.exe$/, "");
  if (self === "cusp-node") return [process.execPath];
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
