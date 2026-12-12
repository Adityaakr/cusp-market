/**
 * The gateway's store of Solana Agent Registry readings, keyed by CUSP provider account: `cli.ts read --save` writes
 * one, `GET /cusp/agent-registry` serves them all to the app's trust page.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import type { AgentRegistryReading } from "@cusp/sdk/agent-registry";

export type Readings = Record<string, AgentRegistryReading>;

export function loadReadings(path: string): Readings {
  if (!existsSync(path)) return {};
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Readings) : {};
}

/** Replaces one provider's reading, atomically. */
export function saveReading(path: string, cuspProvider: string, reading: AgentRegistryReading): Readings {
  const all = { ...loadReadings(path), [cuspProvider]: reading };
  writeFileSync(`${path}.tmp`, JSON.stringify(all, null, 2) + "\n");
  renameSync(`${path}.tmp`, path);
  return all;
}
