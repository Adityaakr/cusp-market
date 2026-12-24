/**
 * A mock CUSP gateway for offline node tests: the gateway side of docs/spec.md section 5 over a real WebSocket.
 * It checks `hello` (signature, clock, nonce replay, subprotocol), sends `welcome`, answers `ping`, sends `req` and
 * `cancel` frames, and checks each receipt the way `api/` does: the gateway's own stream assembler
 * (`api/src/chat/assemble.ts`) rebuilds the answer from the relayed chunks and `verifyReceiptV1` checks it.
 * It also serves `GET /v1/models` from the gateway catalogue (`api/src/catalog/models.ts`), so `cusp-node init` can
 * run against it.
 *
 *   tsx test/mock-gateway.ts --port 18790     # stand-alone, logs connections
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { WebSocketServer, type WebSocket } from "ws";

import { NODE_SUBPROTOCOL, parseFrame, verifyHello, type HelloFrame, type NodeToGatewayFrame, type ProviderStatus, type VoucherFrame } from "@cusp/sdk/node-protocol";
import { publicKeyOf, requestHashV1, verifyDetached, verifyReceiptV1, type CheckResult, type HashedRequest, type SignedReceiptV1 } from "@cusp/sdk/receipt-v1";

import { CATALOG } from "../../api/src/catalog/models";
import { StreamAssembler, type ChunkUsage } from "../../api/src/chat/assemble";
import { generateKey, type KeyFile } from "../src/keys";
import { requestAuthMessage } from "../src/voucher-pull";
import { voucherPayload } from "../src/vouchers";
import { ed25519 } from "@noble/curves/ed25519";

export interface MockRequestResult {
  id: string;
  /** Every raw chunk relayed, in order. */
  chunks: string[];
  frames: number;
  receipt: SignedReceiptV1 | null;
  error: { status: number; code: string; message: string; retryable: boolean } | null;
  check: CheckResult | null;
  /** The usage chunk the engine sent, as relayed. */
  relayedUsage: ChunkUsage | null;
  usageMatches: boolean | null;
  assembled: ReturnType<StreamAssembler["assembled"]>;
  firstChunkMs: number | null;
  totalMs: number;
}

interface Pending {
  hashed: HashedRequest;
  model: string;
  asm: StreamAssembler;
  chunks: string[];
  frames: number;
  started: number;
  firstChunkAt: number | null;
  resolve: (r: MockRequestResult) => void;
  onChunk?: (n: number) => void;
}

export interface MockGatewayOptions {
  port?: number;
  status?: ProviderStatus;
  heartbeatMs?: number;
  gatewayKey?: KeyFile;
  log?: (s: string) => void;
}

export class MockGateway {
  readonly gatewayKey: KeyFile;
  private http: Server | null = null;
  private wss: WebSocketServer | null = null;
  private node: { ws: WebSocket; hello: HelloFrame } | null = null;
  private pending = new Map<string, Pending>();
  private nonces = new Set<string>();
  private seq = 0;
  hellos: HelloFrame[] = [];
  rejected: string[] = [];
  statusFrames: NodeToGatewayFrame[] = [];
  pings = 0;
  /** What `GET /v1/node/vouchers` answers, and who asked. */
  storedVoucher: VoucherFrame | null = null;
  voucherPulls: { provider: string; ok: boolean }[] = [];
  /** What `GET /v1/node/admission` answers (the verifier's admission reports), or null for 404. */
  storedAdmission: unknown[] | null = null;
  /** The unsigned `metrics` extension of each done frame. */
  doneMetrics: unknown[] = [];
  port = 0;
  private connectedWaiters: (() => void)[] = [];

  constructor(private readonly o: MockGatewayOptions = {}) {
    this.gatewayKey = o.gatewayKey ?? generateKey();
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get connected(): boolean {
    return !!this.node;
  }

  get hello(): HelloFrame | null {
    return this.node?.hello ?? null;
  }

  async start(port = this.o.port ?? this.port ?? 0): Promise<void> {
    const http = createServer((req, res) => {
      if (req.url?.startsWith("/v1/node/admission")) {
        const u = new URL(req.url, "http://x");
        const provider = u.searchParams.get("provider") ?? "";
        const m = /^v1 signer=(\S+) ts=(\d+) nonce=([0-9a-f]+) sig=([0-9a-f]+)$/.exec(String(req.headers["x-cusp-auth"] ?? ""));
        const ok = !!m && this.hellos.some((h) => h.signer === m[1] && h.provider === provider) && verifyDetached(m[1]!, requestAuthMessage({ method: "GET", path: u.pathname, owner: provider, channel: null, body: "", ts: Number(m[2]), nonce: m[3]! }), m[4]!);
        if (!ok) return void res.writeHead(401).end();
        if (!this.storedAdmission) return void res.writeHead(404).end();
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ provider, reports: this.storedAdmission }));
      }
      if (req.url?.startsWith("/v1/node/vouchers")) {
        const u = new URL(req.url, "http://x");
        const provider = u.searchParams.get("provider") ?? "";
        const m = /^v1 signer=(\S+) ts=(\d+) nonce=([0-9a-f]+) sig=([0-9a-f]+)$/.exec(String(req.headers["x-cusp-auth"] ?? ""));
        const ok = !!m && this.hellos.some((h) => h.signer === m[1] && h.provider === provider) && verifyDetached(m[1]!, requestAuthMessage({ method: "GET", path: u.pathname, owner: provider, channel: null, body: "", ts: Number(m[2]), nonce: m[3]! }), m[4]!);
        this.voucherPulls.push({ provider, ok });
        if (!ok) return void res.writeHead(401).end();
        if (!this.storedVoucher) return void res.writeHead(404).end();
        const { t: _t, ...v } = this.storedVoucher;
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ voucher: v }));
      }
      if (req.url?.startsWith("/v1/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: CATALOG.map((m) => ({ id: m.id, object: "model", context_length: m.contextLength, cusp: { manifests: m.manifests.map((x) => ({ root: x.root, repo: x.repo, commit: x.commit, file: x.file ?? null, quantization: x.quantization, base: x.base ?? null })), supports: m.supports } })) }));
        return;
      }
      res.writeHead(404).end();
    });
    const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has(NODE_SUBPROTOCOL) ? NODE_SUBPROTOCOL : false) });
    http.on("upgrade", (req, socket, head) => {
      const u = new URL(req.url ?? "/", "http://x");
      if (u.pathname !== "/v1/node/connect" || !u.searchParams.get("signer")) return socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, u.searchParams.get("signer")!));
    });
    await new Promise<void>((r) => http.listen(port, "127.0.0.1", () => r()));
    this.port = (http.address() as AddressInfo).port;
    this.http = http;
    this.wss = wss;
  }

  /** Stop listening and drop the node, as a gateway restart would. */
  async stop(): Promise<void> {
    for (const ws of this.wss?.clients ?? []) ws.terminate();
    this.node = null;
    this.wss?.close();
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()));
    this.http = null;
    this.wss = null;
  }

  waitConnected(ms = 10_000): Promise<void> {
    if (this.node) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("node did not connect")), ms);
      this.connectedWaiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  private accept(ws: WebSocket, expectSigner: string): void {
    const timer = setTimeout(() => ws.close(4001, "hello timeout"), 5000);
    let ready = false;
    ws.on("message", (raw) => {
      const f = parseFrame<NodeToGatewayFrame>(raw.toString());
      if (!f) return ws.close(4002, "bad frame");
      if (!ready) {
        clearTimeout(timer);
        if (f.t !== "hello") return ws.close(4002, "hello first");
        const check = verifyHello(f);
        const reason = !check.ok ? `hello ${check.reason}` : f.signer !== expectSigner ? "hello signer does not match the connect URL" : this.nonces.has(f.nonce) ? "hello replayed" : null;
        if (reason) {
          this.rejected.push(reason);
          return ws.close(4003, reason);
        }
        this.nonces.add(f.nonce);
        this.hellos.push(f);
        ready = true;
        if (this.node) this.node.ws.close(4000, "replaced by a newer connection");
        this.node = { ws, hello: f };
        ws.send(JSON.stringify({ t: "welcome", sessionId: `s${this.hellos.length}`, status: this.o.status ?? "active", heartbeatMs: this.o.heartbeatMs ?? 20_000, gateway: this.gatewayKey.publicKey }));
        for (const w of this.connectedWaiters.splice(0)) w();
        this.o.log?.(`node connected: ${f.signer} (${f.node.models.map((m) => m.id).join(", ")})`);
        return;
      }
      switch (f.t) {
        case "ping":
          this.pings++;
          ws.send(JSON.stringify({ t: "pong", ts: Date.now() }));
          return;
        case "chunks":
          return this.onChunks(f.id, f.data);
        case "done":
          if ((f as { metrics?: unknown }).metrics) this.doneMetrics.push((f as { metrics?: unknown }).metrics);
          return this.finish(f.id, f.receipt, null);
        case "error":
          return this.finish(f.id, null, f);
        case "status":
          this.statusFrames.push(f);
          return;
        default:
          return;
      }
    });
    ws.on("close", () => {
      clearTimeout(timer);
      if (this.node?.ws === ws) {
        this.node = null;
        for (const id of [...this.pending.keys()]) this.finish(id, null, { status: 502, code: "node_disconnected", message: "node disconnected", retryable: true });
      }
    });
  }

  /** Send one chat request to the connected node, as the gateway would after `prepareChat`. */
  request(body: Partial<HashedRequest> & { messages: unknown }, opts: { id?: string; deadlineMs?: number; offerVersion?: number; onChunk?: (n: number) => void } = {}): Promise<MockRequestResult> & { id: string } {
    const id = opts.id ?? `01MOCK${String(++this.seq).padStart(20, "0")}`;
    const hashed: HashedRequest = {
      model: body.model ?? "qwen/qwen3-8b",
      messages: body.messages,
      tools: body.tools ?? null,
      tool_choice: body.tool_choice ?? null,
      response_format: body.response_format ?? null,
      max_tokens: body.max_tokens ?? 256,
      temperature: body.temperature ?? null,
      top_p: body.top_p ?? null,
      top_k: body.top_k ?? null,
      seed: body.seed ?? Math.floor(Math.random() * 2 ** 31),
      stop: body.stop ?? null,
    };
    const p = new Promise<MockRequestResult>((resolve) => {
      if (!this.node) {
        resolve({ id, chunks: [], frames: 0, receipt: null, error: { status: 503, code: "node_offline", message: "no node", retryable: true }, check: null, relayedUsage: null, usageMatches: null, assembled: new StreamAssembler().assembled(), firstChunkMs: null, totalMs: 0 });
        return;
      }
      this.pending.set(id, { hashed, model: hashed.model, asm: new StreamAssembler(), chunks: [], frames: 0, started: Date.now(), firstChunkAt: null, resolve, onChunk: opts.onChunk });
      this.node.ws.send(JSON.stringify({ t: "req", id, body: { ...hashed, stream: true, stream_options: { include_usage: true } }, deadlineMs: opts.deadlineMs ?? 120_000, offerVersion: opts.offerVersion ?? 1 }));
    });
    return Object.assign(p, { id });
  }

  cancel(id: string): void {
    this.node?.ws.send(JSON.stringify({ t: "cancel", id }));
  }

  /** Sign and send a leg-2 voucher with the gateway key. */
  /** A voucher signed with the gateway key, not sent. */
  signVoucher(channel: string, cumulative: bigint, expiresAt = 0n, key = this.gatewayKey): VoucherFrame {
    return { t: "voucher", channel, cumulative: cumulative.toString(), expiresAt: expiresAt.toString(), signer: publicKeyOf(key), signature: Buffer.from(ed25519.sign(voucherPayload(channel, cumulative, expiresAt), key.seed)).toString("hex") };
  }

  sendVoucher(channel: string, cumulative: bigint, expiresAt = 0n, key = this.gatewayKey): VoucherFrame {
    const f: VoucherFrame = { t: "voucher", channel, cumulative: cumulative.toString(), expiresAt: expiresAt.toString(), signer: publicKeyOf(key), signature: Buffer.from(ed25519.sign(voucherPayload(channel, cumulative, expiresAt), key.seed)).toString("hex") };
    this.node?.ws.send(JSON.stringify(f));
    return f;
  }

  /** Close the node's socket from the gateway side. */
  kick(code = 4010, reason = "test"): void {
    this.node?.ws.close(code, reason);
  }

  private onChunks(id: string, data: string[]): void {
    const p = this.pending.get(id);
    if (!p) return;
    p.frames++;
    for (const raw of data) {
      p.chunks.push(raw);
      try {
        p.asm.push(JSON.parse(raw));
      } catch {
        /* the gateway skips bad chunks too */
      }
    }
    if (p.firstChunkAt === null) p.firstChunkAt = Date.now();
    p.onChunk?.(p.chunks.length);
  }

  private finish(id: string, receipt: SignedReceiptV1 | null, error: MockRequestResult["error"]): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    const node = this.node?.hello;
    let check: CheckResult | null = null;
    let usageMatches: boolean | null = null;
    if (receipt) {
      check = verifyReceiptV1(receipt, {
        registeredSigners: node ? [node.signer] : [],
        provider: node?.provider,
        requestId: id,
        model: p.model,
        manifestRoot: node?.node.models.find((m) => m.id === p.model)?.manifestRoot,
        requestHash: requestHashV1(p.hashed),
        response: p.asm.assembled(),
      });
      const u = p.asm.usage;
      const r = receipt.receipt;
      usageMatches = !!u && u.prompt_tokens === r.promptTokens && u.completion_tokens === r.completionTokens && (u.prompt_tokens_details?.cached_tokens ?? 0) === r.cachedTokens;
    }
    p.resolve({
      id,
      chunks: p.chunks,
      frames: p.frames,
      receipt,
      error,
      check,
      relayedUsage: p.asm.usage,
      usageMatches,
      assembled: p.asm.assembled(),
      firstChunkMs: p.firstChunkAt === null ? null : p.firstChunkAt - p.started,
      totalMs: Date.now() - p.started,
    });
  }
}

if (process.argv[1]?.endsWith("mock-gateway.ts")) {
  const i = process.argv.indexOf("--port");
  const g = new MockGateway({ port: i > 0 ? Number(process.argv[i + 1]) : 18790, log: (s) => console.log(new Date().toISOString(), s) });
  void g.start().then(() => console.log(`mock gateway at ${g.url} (gateway key ${g.gatewayKey.publicKey})`));
}
