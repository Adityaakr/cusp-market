/** The node's config file. It holds no secrets: keys live in their own 0600 files. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { NodeModel } from "@cusp/sdk/node-protocol";

export interface ServedModel extends NodeModel {
  /** The engine's own name for this model, sent as `model` to the engine. */
  engineModel: string;
  /** Hugging Face build the manifest pins, for the record. */
  repo: string | null;
  commit: string | null;
  file: string | null;
  /** How the mapping was decided: the gateway catalogue, a Hub pin, or the operator's `--map`. */
  source: "catalogue" | "hub" | "operator";
  /** Set when `init --verify-weights` hashed the local weights file and it matched the pinned manifest. */
  weightsChecked: { path: string; sha256: string; at: string } | null;
}

export interface EngineConfig {
  kind: string;
  /** The engine, or the first replica. */
  url: string;
  version: string | null;
  /** Every replica's URL (url included) when the node fronts more than one engine, e.g. one per GPU. */
  replicas?: string[];
}

/** The engine URLs requests are spread over. */
export function engineUrls(e: EngineConfig): string[] {
  return e.replicas && e.replicas.length ? e.replicas : [e.url];
}

export interface NodeConfig {
  v: 1;
  /** Gateway base URL (https:// or http:// for local runs); the node dials `<api>/v1/node/connect` over ws(s). */
  api: string;
  /** Provider authority public key (base58). */
  provider: string;
  /** Path of the authority keypair when this node holds it (needed for `register`, `offer`, `settle`). */
  authorityKeyPath: string | null;
  receiptKeyPath: string;
  engine: EngineConfig;
  gpuClass: string | null;
  capacity: number;
  models: ServedModel[];
  /** Optional local status server (127.0.0.1) for `status`, health checks and the tray app; 0 disables it. */
  statusPort: number;
  /** Devnet RPC for `register`, `offer`, `settle`; defaults to the public devnet endpoint. */
  rpc: string | null;
  createdAt: string;
}

export function readConfig(path: string): NodeConfig {
  if (!existsSync(path)) throw new Error(`no node config at ${path}: run \`cusp-node init\` first`);
  const c = JSON.parse(readFileSync(path, "utf8")) as NodeConfig;
  if (c.v !== 1) throw new Error(`${path}: unsupported config version ${String((c as { v?: unknown }).v)}`);
  return c;
}

export function writeConfig(path: string, c: NodeConfig): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

/** The `models` list the node announces in `hello` (engine names stay local). */
export function announcedModels(c: Pick<NodeConfig, "models">): NodeModel[] {
  return c.models.map(({ id, manifestRoot, quantization, kvCacheDtype, contextLength, maxOutput, supports }) => ({ id, manifestRoot, quantization, kvCacheDtype, contextLength, maxOutput, supports }));
}

/** `wss://host/v1/node/connect?signer=…` from an https or http API base. */
export function connectUrl(api: string, signer: string): string {
  const u = new URL(api.replace(/\/+$/, "") + "/v1/node/connect");
  u.protocol = u.protocol === "https:" ? "wss:" : u.protocol === "http:" ? "ws:" : u.protocol;
  u.searchParams.set("signer", signer);
  return u.toString();
}
