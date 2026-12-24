# syntax=docker/dockerfile:1.7
# The CUSP provider node as a container. It holds only `cusp-node` (the same single-file binary install.sh downloads)
# and dials out to the gateway, so it needs no open port. The engine runs beside it: see compose.cpu.yml (Ollama)
# and compose.nvidia.yml (vLLM).
#
#   docker build -f node/docker/Dockerfile -t cusp-node .        # from the repository root
#
# Keys live in the /data volume (CUSP_NODE_HOME). Back it up: losing the provider key loses its stake.

ARG NODE_IMAGE=node:22-bookworm-slim
ARG BUN_IMAGE=oven/bun:1.3.14-debian

# The build stages run on the builder's own platform and cross-compile for the target (bun --target), so a
# multi-arch build (`docker buildx build --platform linux/amd64,linux/arm64`) needs no emulation.
FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS bun

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /src
# Dependencies first, so source edits do not reinstall them.
COPY sdk/package.json sdk/package-lock.json sdk/
COPY node/package.json node/package-lock.json node/
# --ignore-scripts: bun bundles the JavaScript itself, so no package's install script (esbuild's binary download for
# tsx, native addons) is needed, and skipping them avoids their races under BuildKit.
RUN npm ci --prefix sdk --omit=dev --no-audit --no-fund --loglevel=error --ignore-scripts \
 && npm ci --prefix node --no-audit --no-fund --loglevel=error --ignore-scripts
COPY sdk sdk
COPY gateway/src/registry gateway/src/registry
COPY node node
ARG TARGETARCH
RUN case "${TARGETARCH:-}" in \
      amd64) t=linux-x64 ;; \
      arm64) t=linux-arm64 ;; \
      "") t="" ;; \
      *) echo "unsupported TARGETARCH ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && if [ -n "$t" ]; then sh node/install/build-binaries.sh --target "$t" --out /out; else sh node/install/build-binaries.sh --host --out /out; fi

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl tini \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 10001 --create-home --shell /usr/sbin/nologin cusp \
 && mkdir -p /data && chown cusp:cusp /data
COPY --from=build /out/cusp-node /usr/local/bin/cusp-node
COPY node/docker/entrypoint.sh /usr/local/bin/cusp-entrypoint
# CUSP_HEALTH_PORT: the node serves /metrics (Prometheus), /healthz and /readyz here. It listens on every interface of
# the container's network only; publish it (`-p 127.0.0.1:9464:8080`) to scrape from the host.
ENV CUSP_NODE_HOME=/data CUSP_HEALTH_PORT=8080 CUSP_HEALTH_HOST=0.0.0.0
EXPOSE 8080
STOPSIGNAL SIGTERM
USER cusp
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 CMD ["cusp-entrypoint", "health"]
ENTRYPOINT ["tini", "--", "cusp-entrypoint"]
CMD ["start"]

LABEL org.opencontainers.image.title="cusp-node" \
      org.opencontainers.image.description="CUSP provider node: serves an inference engine to the CUSP gateway with signed receipts (Solana devnet)" \
      org.opencontainers.image.source="https://github.com/Adityaakr/cusp-market" \
      org.opencontainers.image.licenses="Apache-2.0"
