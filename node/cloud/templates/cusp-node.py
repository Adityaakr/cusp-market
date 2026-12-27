"""CUSP provider node on Modal. Deploy: modal deploy cusp-node.py   Stop: modal app stop cusp-node"""
import os
import subprocess

import modal

app = modal.App("cusp-node")
image = modal.Image.from_registry("ghcr.io/adityaakr/cusp-node:0.1.10-cuda").entrypoint([])
data = modal.Volume.from_name("cusp-node-data", create_if_missing=True)
settings = {"CUSP_PROVIDER":"YOUR_PROVIDER_WALLET_PUBLIC_KEY","VLLM_MODEL":"Qwen/Qwen3-8B","VLLM_REVISION":"b968826d9c46dd6066d109eabc6255188de91218","VLLM_MAX_MODEL_LEN":"24576","VLLM_GPU_MEMORY_UTILIZATION":"0.90","VLLM_TENSOR_PARALLEL":"1","VLLM_TOOL_PARSER":"hermes","CUSP_CAPACITY":"6"}
# Read from your shell at deploy time and stored by Modal as a secret.
secrets = modal.Secret.from_local_environ(["CUSP_CLOUD_CUSP_RECEIPT_KEY"])


@app.function(
    image=image,
    gpu="L4:1",
    secrets=[secrets],
    volumes={"/data": data},
    # One receipt key is one connection, so there is exactly one container, always on.
    min_containers=1,
    max_containers=1,
    timeout=24 * 60 * 60,
)
@modal.web_server(8080, startup_timeout=300, requires_proxy_auth=True)
def node():
    env = {**os.environ, **settings}
    for name in list(env):
        if name.startswith("CUSP_CLOUD_"):
            env[name[len("CUSP_CLOUD_"):]] = env.pop(name)
    subprocess.Popen(["/usr/local/bin/cusp-gpu-node"], env=env)
