# The engine base image for tests: Node.js and the stub `vllm` in place of vLLM.
FROM node:22-bookworm-slim
COPY --chmod=755 vllm.mjs /usr/local/lib/stub/vllm.mjs
RUN ln -s /usr/local/lib/stub/vllm.mjs /usr/local/bin/vllm
