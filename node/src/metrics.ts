/**
 * Prometheus metrics and probe endpoints for operators who run nodes on servers: `/metrics`, `/healthz`, `/readyz`.
 *
 * Off unless `--health-port` or $CUSP_HEALTH_PORT is set. It listens on 127.0.0.1 unless $CUSP_HEALTH_HOST names another
 * address (the container images set 0.0.0.0, which is the container's own network), for a load balancer or Prometheus. It serves numbers and model ids only, never keys, prompts or answers.
 */
import { createServer, type Server } from "node:http";

import type { ServedEvent } from "./serve";
import type { RuntimeState } from "./state";

/** Seconds. Wide enough for a queued request on a busy GPU and fine enough to see a warm first token. */
const BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300];

class Histogram {
  private readonly counts = BUCKETS.map(() => 0);
  private sum = 0;
  private n = 0;

  observe(seconds: number): void {
    this.n++;
    this.sum += seconds;
    BUCKETS.forEach((b, i) => {
      if (seconds <= b) this.counts[i]!++;
    });
  }

  lines(name: string, labels: string): string[] {
    const sep = labels ? "," : "";
    return [
      ...BUCKETS.map((b, i) => `${name}_bucket{${labels}${sep}le="${b}"} ${this.counts[i]}`),
      `${name}_bucket{${labels}${sep}le="+Inf"} ${this.n}`,
      `${name}_sum{${labels}} ${Number(this.sum.toFixed(6))}`,
      `${name}_count{${labels}} ${this.n}`,
    ];
  }
}

interface PerModel {
  ok: number;
  failed: Map<string, number>;
  prompt: number;
  completion: number;
  ttft: Histogram;
  latency: Histogram;
}

const label = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const usdc = (micro: string) => Number(BigInt(micro)) / 1e6;

/** Counts since this process started, as Prometheus expects: it handles restarts itself. */
export class Metrics {
  private models = new Map<string, PerModel>();

  /** `models` are listed at zero from the start, so a rate over the first request is not lost. */
  constructor(models: string[] = []) {
    for (const m of models) this.of(m);
  }

  private of(model: string): PerModel {
    let m = this.models.get(model);
    if (!m) this.models.set(model, (m = { ok: 0, failed: new Map(), prompt: 0, completion: 0, ttft: new Histogram(), latency: new Histogram() }));
    return m;
  }

  record(e: ServedEvent): void {
    const m = this.of(e.model);
    if (!e.ok) {
      const code = e.code ?? "unknown";
      m.failed.set(code, (m.failed.get(code) ?? 0) + 1);
      return;
    }
    m.ok++;
    m.prompt += e.promptTokens;
    m.completion += e.completionTokens;
    m.ttft.observe(e.ttftMs / 1000);
    m.latency.observe(e.latencyMs / 1000);
  }

  render(s: RuntimeState): string {
    const out: string[] = [];
    const metric = (name: string, type: "gauge" | "counter" | "histogram", help: string, lines: string[]) => out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...lines);
    const gauge = (name: string, help: string, v: number) => metric(name, "gauge", help, [`${name} ${v}`]);
    const each = (f: (id: string, m: PerModel) => string[]) => [...this.models].flatMap(([id, m]) => f(`model="${label(id)}"`, m));

    metric("cusp_node_info", "gauge", "Version, provider and receipt key of this node.", [`cusp_node_info{version="${label(s.version)}",provider="${label(s.provider)}",signer="${label(s.signer)}",engine="${label(s.engine.kind)}",engine_version="${label(s.engine.version ?? "")}"} 1`]);
    gauge("cusp_node_connected", "1 while the gateway link is up.", s.link.phase === "connected" ? 1 : 0);
    gauge("cusp_node_link_connects", "Times the gateway link came up in this run.", s.link.connects);
    const phase = s.load?.phase ?? "ready";
    metric("cusp_node_engine_phase", "gauge", "1 for the engine's current phase.", ["loading", "ready", "draining"].map((p) => `cusp_node_engine_phase{phase="${p}"} ${p === phase ? 1 : 0}`));
    if (s.load?.coldStartMs != null) gauge("cusp_node_cold_start_seconds", "Boot to engine ready, last start.", s.load.coldStartMs / 1000);
    gauge("cusp_node_inflight_requests", "Requests being served now.", s.inflight);
    gauge("cusp_node_capacity_requests", "Requests this node accepts at once.", s.capacity);
    metric("cusp_node_requests_total", "counter", "Finished requests by result code.", each((l, m) => [`cusp_node_requests_total{${l},code="ok"} ${m.ok}`, ...[...m.failed].map(([c, n]) => `cusp_node_requests_total{${l},code="${label(c)}"} ${n}`)]));
    metric("cusp_node_tokens_total", "counter", "Tokens served, as the engine counted them.", each((l, m) => [`cusp_node_tokens_total{${l},kind="prompt"} ${m.prompt}`, `cusp_node_tokens_total{${l},kind="completion"} ${m.completion}`]));
    metric("cusp_node_ttft_seconds", "histogram", "Time to first token of successful requests.", each((l, m) => m.ttft.lines("cusp_node_ttft_seconds", l)));
    metric("cusp_node_request_seconds", "histogram", "Total time of successful requests.", each((l, m) => m.latency.lines("cusp_node_request_seconds", l)));
    // The rolling window (last 500 requests) and the engine's own gauges, when known.
    const w = s.window;
    if (w && w.n) {
      if (w.gapP95Ms !== null) gauge("cusp_node_window_gap_p95_seconds", "p95 inter-chunk gap over the recent window.", w.gapP95Ms / 1000);
      if (w.decodeTpsP50 !== null) gauge("cusp_node_window_decode_tokens_per_second", "Median decode speed over the recent window.", w.decodeTpsP50);
      if (w.cacheHitRatio !== null) gauge("cusp_node_window_cache_hit_ratio", "Share of prompt tokens served from the prefix cache, recent window.", w.cacheHitRatio);
      if (w.goodput !== null) gauge("cusp_node_window_goodput_ratio", "Share of recent requests that succeeded within the SLO.", w.goodput);
    }
    const es = s.engineStats;
    if (es) {
      if (es.running !== null) gauge("cusp_node_engine_running_requests", "Sequences the engine is decoding, from its /metrics.", es.running);
      if (es.waiting !== null) gauge("cusp_node_engine_waiting_requests", "Requests queued inside the engine, from its /metrics.", es.waiting);
      if (es.kvUsage !== null) gauge("cusp_node_engine_kv_cache_usage_ratio", "KV cache in use, 0 to 1, from the engine's /metrics.", es.kvUsage);
    }
    gauge("cusp_node_earned_test_usdc", "Vouchers received so far, in devnet test USDC.", usdc(s.total.earnedMicro));
    gauge("cusp_node_unsettled_test_usdc", "Vouchers not settled yet, in devnet test USDC.", usdc(s.total.unsettledMicro));
    return out.join("\n") + "\n";
  }
}

/**
 * `/healthz` is 200 while the process runs, loading included, so a platform does not kill a node that is still loading
 * its model. `/readyz` is 200 only when the node can take requests.
 */
export function startHealthServer(port: number, metrics: Metrics, state: () => RuntimeState, log?: (s: string) => void, host = process.env.CUSP_HEALTH_HOST || "127.0.0.1"): Server | null {
  if (!port) return null;
  const server = createServer((req, res) => {
    const s = state();
    const send = (code: number, type: string, body: string) => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "text/plain", "GET only\n");
    const phase = s.load?.phase ?? "ready";
    switch ((req.url ?? "/").split("?")[0]) {
      case "/":
      case "/healthz":
        return send(200, "text/plain", "ok\n");
      case "/readyz": {
        const ready = s.link.phase === "connected" && phase === "ready";
        return send(ready ? 200 : 503, "application/json", JSON.stringify({ ready, link: s.link.phase, engine: phase }) + "\n");
      }
      case "/metrics":
        return send(200, "text/plain; version=0.0.4; charset=utf-8", metrics.render(s));
      default:
        return send(404, "text/plain", "not found\n");
    }
  });
  server.on("error", (e) => log?.(`health server: ${(e as Error).message}`));
  server.listen(port, host);
  return server;
}
