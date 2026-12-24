/**
 * A small HTTP server on 127.0.0.1 only: `/health`, `/status`, `/v1/models` and `/.well-known/cusp-node.json`.
 * `cusp-node status`, the tray app and health checks read it. It never serves inference and never listens publicly.
 */
import { createServer, type Server } from "node:http";

import type { NodeConfig } from "./config";
import type { RuntimeState } from "./state";

export function startStatusServer(port: number, cfg: NodeConfig, state: () => RuntimeState, log?: (s: string) => void): Server | null {
  if (!port) return null;
  const server = createServer((req, res) => {
    const s = state();
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body, null, 2));
    };
    const path = (req.url ?? "/").split("?")[0];
    if (req.method !== "GET") return send(405, { error: "GET only" });
    switch (path) {
      case "/health":
        return send(s.link.phase === "connected" ? 200 : 503, { ok: s.link.phase === "connected", phase: s.link.phase, status: s.link.status, engine: s.load?.phase ?? null, coldStartMs: s.load?.coldStartMs ?? null, inflight: s.inflight, capacity: s.capacity });
      case "/status":
        return send(200, s);
      case "/v1/models":
        return send(200, { object: "list", data: cfg.models.map((m) => ({ id: m.id, object: "model", owned_by: cfg.provider, cusp: { manifestRoot: m.manifestRoot, quantization: m.quantization, contextLength: m.contextLength } })) });
      case "/.well-known/cusp-node.json":
        return send(200, {
          schema: "cusp.node/1",
          version: s.version,
          provider: cfg.provider,
          signer: s.signer,
          engine: cfg.engine.kind,
          engineVersion: cfg.engine.version,
          gpuClass: cfg.gpuClass,
          servedVia: "self",
          upstream: null,
          models: cfg.models.map((m) => ({ id: m.id, manifestRoot: m.manifestRoot, quantization: m.quantization, kvCacheDtype: m.kvCacheDtype, contextLength: m.contextLength, maxOutput: m.maxOutput, supports: m.supports, repo: m.repo, commit: m.commit, file: m.file, weightsChecked: m.weightsChecked })),
        });
      default:
        return send(404, { error: "not found" });
    }
  });
  server.on("error", (e) => log?.(`status server: ${(e as Error).message}`));
  server.listen(port, "127.0.0.1");
  return server;
}
