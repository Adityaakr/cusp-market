# syntax=docker/dockerfile:1.7
# vLLM and cusp-node in one image, for clouds that rent one container per GPU. See cusp-gpu-node.sh for the settings.
#
#   docker build -f node/docker/Dockerfile -t cusp-node:local .                                    # the node, first
#   docker build --platform linux/amd64 -f node/cloud/docker/Dockerfile -t cusp-gpu-node node/cloud/docker
#
# The vLLM version is the one node/docker/compose.nvidia.yml pins. The image adds about 100 MB to vLLM's own.

ARG CUSP_NODE_IMAGE=cusp-node:local
ARG ENGINE_IMAGE=vllm/vllm-openai:v0.35.0@sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56

FROM ${CUSP_NODE_IMAGE} AS node

FROM ${ENGINE_IMAGE}
# --link: these layers do not depend on the 10 GB below them, so publishing never has to unpack it.
COPY --link --from=node /usr/local/bin/cusp-node /usr/local/bin/cusp-node
COPY --link --from=node /usr/bin/tini /usr/local/bin/tini
COPY --link cusp-gpu-node.sh /usr/local/bin/cusp-gpu-node
ENV CUSP_DATA=/data CUSP_HEALTH_PORT=8080 CUSP_HEALTH_HOST=0.0.0.0
VOLUME ["/data"]
EXPOSE 8080
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/tini", "--", "/usr/local/bin/cusp-gpu-node"]
CMD []

LABEL org.opencontainers.image.title="cusp-gpu-node" \
      org.opencontainers.image.description="vLLM and a CUSP provider node in one container (Solana devnet)" \
      org.opencontainers.image.source="https://github.com/Adityaakr/cusp-market" \
      org.opencontainers.image.licenses="Apache-2.0"
