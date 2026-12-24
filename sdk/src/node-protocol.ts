/**
 * The provider node to gateway protocol (docs/spec.md section 5): a node dials out over a WebSocket, so it needs no
 * tunnel, domain or open port. Frames are JSON text messages with a `t` field. Depends only on @noble.
 */
import type { CommunityInfo } from "./community";
import { randomNonceHex, signDetached, verifyDetached, type Ed25519Seed, publicKeyOf, type SignedReceiptV1 } from "./receipt-v1";

export const NODE_SUBPROTOCOL = "cusp-node.v1";
export const NODE_HELLO_DOMAIN = "cusp.node.hello.v1";
/** How far a hello's timestamp may be from the gateway's clock. */
export const HELLO_MAX_SKEW_SECS = 60;

export type ProviderStatus = "registered" | "probation" | "active" | "suspended" | "unregistered";

export interface NodeModel {
  /** CUSP model id, `author/slug`. */
  id: string;
  manifestRoot: string;
  quantization: string;
  kvCacheDtype: string | null;
  contextLength: number;
  maxOutput: number;
  supports: { tools: boolean; json: boolean; reasoning: boolean; logprobs: boolean };
  /** Set on a model outside the catalogue that this provider publishes; `manifestRoot` is then its fingerprint. */
  community?: CommunityInfo;
}

/** `loading`: the engine is not answering yet. `draining`: finishing what it has. Only `ready` nodes get requests. */
export type NodePhase = "loading" | "ready" | "draining";

/** What a node says about its engine's readiness. A node that sends none (older versions) counts as `ready`. */
export interface NodeLoad {
  phase: NodePhase;
  /** Unix ms when this phase began. */
  since: number;
  /** How long the last start took, from boot to the engine answering; null until it has happened once. */
  coldStartMs: number | null;
  /** Models this node will serve once loaded. They are not in `models`, so a gateway that ignores `load` stays safe. */
  pending: NodeModel[];
}

export interface NodeInfo {
  version: string;
  engine: string;
  engineVersion: string | null;
  gpuClass: string | null;
  /** Requests the node serves at once. */
  capacity: number;
  models: NodeModel[];
  /** Optional HTTPS endpoint for direct mode. */
  endpoint?: string;
  load?: NodeLoad;
  /** Optional abilities, by name. `cosign`: answers `cosign` frames. Older versions send none. */
  features?: string[];
}

export interface HelloFrame {
  t: "hello";
  v: 1;
  provider: string;
  signer: string;
  ts: number;
  nonce: string;
  sig: string;
  node: NodeInfo;
}

export interface WelcomeFrame {
  t: "welcome";
  sessionId: string;
  status: ProviderStatus;
  heartbeatMs: number;
  /** The key that signs this provider's leg-2 vouchers (the gateway's router key): accept vouchers only from it. */
  gateway: string;
  /** The key that countersigns receipts, when the gateway names it (it may differ from `gateway`). */
  countersigner?: string;
}

export interface RequestFrame {
  t: "req";
  id: string;
  /** OpenAI chat request with `stream: true`, `stream_options.include_usage: true`, model = CUSP model id. */
  body: Record<string, unknown>;
  deadlineMs: number;
  offerVersion: number;
}

export interface ChunksFrame {
  t: "chunks";
  id: string;
  /** Raw OpenAI chunk JSON strings, in order. */
  data: string[];
}

export interface DoneFrame {
  t: "done";
  id: string;
  receipt: SignedReceiptV1;
}

export interface ErrorFrame {
  t: "error";
  id: string;
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

export interface CancelFrame {
  t: "cancel";
  id: string;
}

/** A leg-2 voucher on the provider's Foundation payment channel (docs/spec.md section 7). */
export interface VoucherFrame {
  t: "voucher";
  channel: string;
  /** Cumulative micro-USDC, decimal string. */
  cumulative: string;
  expiresAt: string;
  signer: string;
  /** Hex ed25519 over the Foundation 50-byte voucher payload. */
  signature: string;
}

/**
 * The engine's own load, read from its metrics endpoint (bench/src/engine-metrics.ts names them per engine). Not signed:
 * the gateway uses it to route, and checks it against what it measures.
 */
export interface NodeStats {
  /** Requests the engine is decoding now. */
  running: number;
  /** Requests waiting in the engine's queue. */
  waiting: number;
  /** KV cache in use, 0..1; null when the engine does not report it (llama-server), never 0 for unknown. */
  kvUsage: number | null;
  /** Unix ms when the engine was read. */
  at: number;
}

export interface StatusFrame {
  t: "status";
  inflight: number;
  capacity: number;
  models?: NodeModel[];
  load?: NodeLoad;
  stats?: NodeStats;
}

/** Keep `model` loaded until `until` (unix ms): it is in the gateway's warm pool. Nodes may ignore it. */
export interface WarmFrame {
  t: "warm";
  model: string;
  until: number;
}

/**
 * Asks the node to sign a registration transaction with its receipt key: the program wants that key's signature beside
 * the provider wallet's on `add_receipt_key`. The node checks every instruction before signing (node/src/cosign.ts).
 */
export interface CosignFrame {
  t: "cosign";
  id: string;
  /** Base64 legacy transaction message. */
  message: string;
}

export interface CosignedFrame {
  t: "cosigned";
  id: string;
  /** Hex ed25519 over the message; null when the node refused, with the reason in `error`. */
  signature: string | null;
  error?: string;
}

/** The provider's standing changed while the node was connected (registered, admitted, suspended). */
export interface ProviderFrame {
  t: "provider";
  status: ProviderStatus;
}

export interface PingFrame {
  t: "ping" | "pong";
  ts: number;
}

export type NodeToGatewayFrame = HelloFrame | ChunksFrame | DoneFrame | ErrorFrame | StatusFrame | CosignedFrame | PingFrame;
export type GatewayToNodeFrame = WelcomeFrame | RequestFrame | CancelFrame | VoucherFrame | WarmFrame | CosignFrame | ProviderFrame | PingFrame;

export function helloMessage(f: Pick<HelloFrame, "provider" | "signer" | "ts" | "nonce">): Uint8Array {
  return new TextEncoder().encode([NODE_HELLO_DOMAIN, f.provider, f.signer, String(f.ts), f.nonce].join("\n"));
}

/** Build a signed hello. `signerKey` is the node's receipt key; `provider` is the provider authority. */
export function makeHello(signerKey: Ed25519Seed, provider: string, node: NodeInfo, now = Math.floor(Date.now() / 1000), nonce = randomNonceHex()): HelloFrame {
  const signer = publicKeyOf(signerKey);
  const sig = signDetached(signerKey, helloMessage({ provider, signer, ts: now, nonce }));
  return { t: "hello", v: 1, provider, signer, ts: now, nonce, sig, node };
}

export type HelloCheck = { ok: true } | { ok: false; reason: "version" | "signature" | "stale" | "malformed" };

/** Check a hello's shape, signature and clock. Registration and nonce replay are the gateway's to check. */
export function verifyHello(f: unknown, now = Math.floor(Date.now() / 1000)): HelloCheck {
  const h = f as Partial<HelloFrame> | null;
  if (!h || h.t !== "hello") return { ok: false, reason: "malformed" };
  if (typeof h.provider !== "string" || typeof h.signer !== "string" || typeof h.nonce !== "string" || typeof h.sig !== "string" || !Number.isInteger(h.ts) || !h.node || !Array.isArray(h.node.models)) {
    return { ok: false, reason: "malformed" };
  }
  if (!/^[0-9a-f]{32}$/.test(h.nonce)) return { ok: false, reason: "malformed" };
  if (h.v !== 1) return { ok: false, reason: "version" };
  if (Math.abs(now - (h.ts as number)) > HELLO_MAX_SKEW_SECS) return { ok: false, reason: "stale" };
  const ok = verifyDetached(h.signer, helloMessage({ provider: h.provider, signer: h.signer, ts: h.ts as number, nonce: h.nonce }), h.sig);
  return ok ? { ok: true } : { ok: false, reason: "signature" };
}

export function parseFrame<T extends { t: string }>(raw: string | ArrayBuffer): T | null {
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    const v = JSON.parse(text) as T;
    return v && typeof v === "object" && typeof v.t === "string" ? v : null;
  } catch {
    return null;
  }
}
