/**
 * An x402 session's state on disk, so a restarted agent keeps using the channel it already paid into.
 *
 * One process per file: two agents counting on one channel would each see the other's charges as wrong. Each process
 * locks the first free slot (`<payer>-1.json`, `<payer>-2.json`, …) and so gets a channel, and a cap, of its own. A lock
 * left by a process that is gone is taken over.
 */
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { X402SessionState, X402SessionStore } from "@cusp/sdk/x402-session";

export const DEFAULT_SESSION_DIR = join(homedir(), ".cusp", "x402-sessions");
const MAX_SLOTS = 32;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

function lock(path: string): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const pid = Number(readFileSync(path, "utf8"));
      if (!pid || alive(pid)) return false;
      rmSync(path, { force: true });
    }
  }
  return false;
}

export class FileX402SessionStore implements X402SessionStore {
  readonly path: string;
  private readonly lockPath: string;

  constructor(payer: string, dir = DEFAULT_SESSION_DIR) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (let n = 1; n <= MAX_SLOTS; n++) {
      const path = join(dir, `${payer}-${n}.json`);
      if (!lock(`${path}.lock`)) continue;
      this.path = path;
      this.lockPath = `${path}.lock`;
      process.once("exit", () => this.release());
      return;
    }
    throw new Error(`all ${MAX_SLOTS} x402 sessions of this wallet are in use; see ${dir}`);
  }

  load(payer: string): X402SessionState | null {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    const s = JSON.parse(text) as X402SessionState;
    if (s.payer !== payer) throw new Error(`${this.path} belongs to another wallet`);
    return s;
  }

  save(s: X402SessionState): void {
    // Written whole or not at all: this file is what finds the deposit again.
    writeFileSync(`${this.path}.tmp`, JSON.stringify(s, null, 2), { mode: 0o600 });
    renameSync(`${this.path}.tmp`, this.path);
  }

  /** Let another process use this session. */
  release(): void {
    rmSync(this.lockPath, { force: true });
  }
}
