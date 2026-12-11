import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { sleep } from "./http";

export const GATEWAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TSX = join(GATEWAY_DIR, "node_modules/.bin/tsx");

const children = new Set<ChildProcess>();
let hooked = false;

function hookExit() {
  if (hooked) return;
  hooked = true;
  const killAll = () => {
    for (const c of children) c.kill("SIGTERM");
  };
  process.on("exit", killAll);
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      killAll();
      process.exit(130);
    });
  }
}

/** Run one of this package's entry points as a child process, logging to `<logDir>/<name>.log`. */
export function spawnService(name: string, script: string, args: string[], logDir: string): ChildProcess {
  hookExit();
  mkdirSync(logDir, { recursive: true });
  const out = createWriteStream(join(logDir, `${name}.log`), { flags: "a" });
  const child = spawn(TSX, [join(GATEWAY_DIR, script), ...args], { cwd: GATEWAY_DIR, stdio: ["ignore", "pipe", "pipe"], env: process.env });
  child.stdout!.pipe(out);
  child.stderr!.pipe(out);
  children.add(child);
  child.on("exit", () => children.delete(child));
  return child;
}

export function stopService(child: ChildProcess): Promise<void> {
  return new Promise((r) => {
    if (child.exitCode !== null) return r();
    child.once("exit", () => r());
    child.kill("SIGTERM");
  });
}

export async function waitHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {
      // not up yet
    }
    if (Date.now() > until) throw new Error(`timed out waiting for ${url}`);
    await sleep(250);
  }
}
