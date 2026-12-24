/**
 * The node's one outbound connection (docs/spec.md section 5). Dials the gateway, sends a freshly signed `hello`,
 * waits for `welcome`, keeps the link alive with `ping`/`pong`, and reconnects with jittered exponential backoff.
 * No inbound port, tunnel or domain is needed.
 */
import { NODE_SUBPROTOCOL, parseFrame, type GatewayToNodeFrame, type HelloFrame, type NodeToGatewayFrame, type WelcomeFrame } from "@cusp/sdk/node-protocol";

export type LinkPhase = "connecting" | "awaiting-welcome" | "connected" | "backoff" | "stopped";

export interface LinkState {
  phase: LinkPhase;
  welcome: WelcomeFrame | null;
  connectedAt: number | null;
  connects: number;
  lastClose: { code: number; reason: string; at: number } | null;
  nextAttemptAt: number | null;
}

export interface LinkOptions {
  url: string;
  /** Called on every attempt: each hello carries a fresh timestamp and nonce. */
  hello: () => HelloFrame;
  onFrame: (f: GatewayToNodeFrame) => void;
  onState?: (s: LinkState) => void;
  /** Called when the link drops, so in-flight work can be aborted (the gateway fails it over). */
  onDown?: () => void;
  WebSocketImpl?: typeof WebSocket;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  /** Close and redial when nothing (frame or pong) arrives for this many heartbeat intervals. */
  silenceFactor?: number;
  log?: (s: string) => void;
}

const WELCOME_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 15_000;

export class GatewayLink {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private stopped = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private welcomeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastHeard = 0;
  readonly state: LinkState = { phase: "stopped", welcome: null, connectedAt: null, connects: 0, lastClose: null, nextAttemptAt: null };

  constructor(private readonly o: LinkOptions) {}

  start(): void {
    this.stopped = false;
    this.dial();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.teardown();
    try {
      this.ws?.close(1000, "node stopping");
    } catch {
      /* already closed */
    }
    this.ws = null;
    this.set({ phase: "stopped", nextAttemptAt: null });
  }

  /** Send a frame when the gateway has welcomed this node; frames are dropped while disconnected. */
  send(f: NodeToGatewayFrame): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1 || this.state.phase !== "connected") return false;
    ws.send(JSON.stringify(f));
    return true;
  }

  private set(p: Partial<LinkState>): void {
    Object.assign(this.state, p);
    this.o.onState?.({ ...this.state });
  }

  private log(s: string): void {
    this.o.log?.(s);
  }

  private dial(): void {
    if (this.stopped) return;
    const Impl = this.o.WebSocketImpl ?? globalThis.WebSocket;
    this.set({ phase: "connecting", nextAttemptAt: null });
    let ws: WebSocket;
    try {
      ws = new Impl(this.o.url, NODE_SUBPROTOCOL);
    } catch (e) {
      this.log(`connect failed: ${(e as Error).message}`);
      return this.scheduleRetry();
    }
    this.ws = ws;
    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      if (connectTimer) clearTimeout(connectTimer);
      this.lastHeard = Date.now();
      ws.send(JSON.stringify(this.o.hello()));
      this.set({ phase: "awaiting-welcome" });
      this.welcomeTimer = setTimeout(() => {
        this.log("no welcome from the gateway; reconnecting");
        ws.close(4008, "no welcome");
      }, WELCOME_TIMEOUT_MS);
    });
    ws.addEventListener("message", (ev: MessageEvent) => {
      if (this.ws !== ws) return;
      this.lastHeard = Date.now();
      const f = parseFrame<GatewayToNodeFrame>(typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer));
      if (!f) return;
      if (f.t === "welcome") return this.onWelcome(ws, f);
      if (f.t === "ping") {
        ws.send(JSON.stringify({ t: "pong", ts: Date.now() }));
        return;
      }
      if (f.t === "pong") return;
      if (this.state.phase === "connected") this.o.onFrame(f);
    });
    const closed = (code: number, reason: string) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (connectTimer) clearTimeout(connectTimer);
      this.teardown();
      const was = this.state.phase;
      this.set({ lastClose: { code, reason, at: Date.now() }, welcome: null, connectedAt: null });
      if (was === "connected") this.o.onDown?.();
      if (this.stopped) return;
      this.log(`gateway link closed: ${code}${reason ? ` ${reason}` : ""}${hint(code, reason)}`);
      this.scheduleRetry(code === 4000 ? 60_000 : undefined);
    };
    // Some WebSocket clients (Node's built-in one) report a refused connection with `error` only and never `close`.
    const connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (ws.readyState !== 1) {
        closed(4008, "connect timeout");
        try {
          ws.close();
        } catch {
          /* never opened */
        }
      }
    }, CONNECT_TIMEOUT_MS);
    ws.addEventListener("close", (ev: CloseEvent) => closed(ev.code, ev.reason));
    ws.addEventListener("error", () => {
      if (ws.readyState !== 1) closed(1006, "connect failed");
    });
  }

  private onWelcome(ws: WebSocket, f: WelcomeFrame): void {
    if (this.welcomeTimer) clearTimeout(this.welcomeTimer);
    this.welcomeTimer = null;
    this.attempt = 0;
    this.set({ phase: "connected", welcome: f, connectedAt: Date.now(), connects: this.state.connects + 1 });
    const every = Math.max(1000, Math.floor((f.heartbeatMs || 20_000) / 2));
    const silence = every * (this.o.silenceFactor ?? 4);
    this.pingTimer = setInterval(() => {
      if (Date.now() - this.lastHeard > silence) {
        this.log(`no word from the gateway for ${Date.now() - this.lastHeard} ms; reconnecting`);
        ws.close(4009, "heartbeat timeout");
        return;
      }
      if (ws.readyState === 1) ws.send(JSON.stringify({ t: "ping", ts: Date.now() }));
    }, every);
  }

  private teardown(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.welcomeTimer) clearTimeout(this.welcomeTimer);
    this.pingTimer = null;
    this.welcomeTimer = null;
  }

  private scheduleRetry(minMs?: number): void {
    if (this.stopped) return;
    const base = this.o.initialBackoffMs ?? 500;
    const cap = this.o.maxBackoffMs ?? 30_000;
    const exp = Math.min(cap, base * 2 ** this.attempt);
    // Full jitter, so a gateway restart is not met by every node at once.
    const delay = Math.max(minMs ?? 0, Math.floor(exp / 2 + Math.random() * (exp / 2)));
    this.attempt++;
    this.set({ phase: "backoff", nextAttemptAt: Date.now() + delay });
    this.retryTimer = setTimeout(() => this.dial(), delay);
  }
}

function hint(code: number, reason: string): string {
  if (code === 4003 && /stale/.test(reason)) return " (this machine's clock is more than 60 s off; sync it)";
  if (code === 4003 && /signature|signer/.test(reason)) return " (the receipt key does not match; check ~/.cusp/node/receipt-key.json)";
  if (code === 4000) return " (another node is using this receipt key; each machine needs its own key)";
  return "";
}
