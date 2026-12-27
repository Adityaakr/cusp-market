/** The node's config file. It holds no secrets: keys live in their own 0600 files. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { NodeModel } from "@cusp/sdk/node-protocol";

import type { PhonePolicy } from "./phone";

export interface ServedModel extends NodeModel {
  /** The engine's own name for this model, sent as `model` to the engine. */
  engineModel: string;
  /** Hugging Face build the manifest pins, for the record. */
  repo: string | null;
  commit: string | null;
  file: string | null;
  /** How the mapping was decided: the gateway catalogue, a Hub pin, the operator's `--map`, or `models publish`. */
  source: "catalogue" | "hub" | "operator" | "community";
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
  /** Set on a phone (Android in Termux): serve only while it is charging, on Wi-Fi and cool enough (phone.ts). */
  phone?: PhonePolicy;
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
  return c.models.map(({ id, manifestRoot, quantization, kvCacheDtype, contextLength, maxOutput, supports, community }) => ({ id, manifestRoot, quantization, kvCacheDtype, contextLength, maxOutput, supports, ...(community ? { community } : {}) }));
}

/**
 * The gateway must be reached over TLS: its connection carries buyers' prompts, and the node signs what arrives on it.
 * Plain http is accepted only for a gateway on this machine (`host.docker.internal` is the same machine seen from a
 * container). Throws otherwise, and on a URL with a user name or password in it.
 */
export function secureApi(api: string): string {
  let u: URL;
  try {
    u = new URL(api);
  } catch {
    throw new Error(`the gateway address is not a URL: ${api}`);
  }
  if (u.username || u.password) throw new Error("the gateway address must not contain a user name or password");
  const local = u.hostname === "localhost" || u.hostname === "[::1]" || u.hostname === "host.docker.internal" || /^127(\.\d{1,3}){3}$/.test(u.hostname);
  const ok = u.protocol === "https:" || u.protocol === "wss:" || (local && (u.protocol === "http:" || u.protocol === "ws:"));
  if (!ok) throw new Error(`the gateway must use https (plain http is for a gateway on this machine only): ${u.origin}`);
  return api.replace(/\/+$/, "");
}

/** `wss://host/v1/node/connect?signer=…` from an https API base (or http, for a gateway on this machine). */
export function connectUrl(api: string, signer: string): string {
  secureApi(api);
  const u = new URL(api.replace(/\/+$/, "") + "/v1/node/connect");
  u.protocol = u.protocol === "https:" ? "wss:" : u.protocol === "http:" ? "ws:" : u.protocol;
  u.searchParams.set("signer", signer);
  return u.toString();
}
