/**
 * Modal: deploys a small app with the `modal` command. A CUSP node dials out and has to stay up, so the app keeps one
 * container warm instead of scaling on HTTP traffic. https://modal.com/docs
 */
import { CloudError, tool, type CloudProvider, type Plan } from "../provider";
import { gpuName, HEALTH_PORT, type LaunchSpec } from "../spec";

const how = "pip install modal && modal setup";
/** Modal reads the secrets from this process's environment, so they are in no file and no argument list. */
const PREFIX = "CUSP_CLOUD_";

export function modalApp(s: LaunchSpec): string {
  const py = JSON.stringify; // JSON strings and string maps are valid Python literals
  return `"""CUSP provider node on Modal. Deploy: modal deploy ${s.name}.py   Stop: modal app stop ${s.name}"""
import os
import subprocess

import modal

app = modal.App(${py(s.name)})
image = modal.Image.from_registry(${py(s.image)}).entrypoint([])
data = modal.Volume.from_name(${py(`${s.name}-data`)}, create_if_missing=True)
settings = ${py(s.env)}
# Read from your shell at deploy time and stored by Modal as a secret.
secrets = modal.Secret.from_local_environ(${py(Object.keys(s.secrets).map((k) => PREFIX + k))})


@app.function(
    image=image,
    gpu=${py(`${gpuName(s, "modal")}:${s.gpus}`)},
    secrets=[secrets],
    volumes={"/data": data},
    # One receipt key is one connection, so there is exactly one container, always on.
    min_containers=1,
    max_containers=1,
    timeout=24 * 60 * 60,
)
@modal.web_server(${HEALTH_PORT}, startup_timeout=300, requires_proxy_auth=True)
def node():
    env = {**os.environ, **settings}
    for name in list(env):
        if name.startswith(${py(PREFIX)}):
            env[name[len(${py(PREFIX)}):]] = env.pop(name)
    subprocess.Popen(["/usr/local/bin/cusp-gpu-node"], env=env)
`;
}

export const modal: CloudProvider = {
  id: "modal",
  label: "Modal",
  auth: { tool: "modal", how },
  multiGpu: true,
  plan: (s): Plan => ({ what: `modal deploy ${s.name}.py`, file: `${s.name}.py`, body: modalApp(s) }),
  async quote(c) {
    await tool(c, "Modal", "modal", ["profile", "current"], { how });
    return { usdPerHour: null, detail: "one container kept warm, billed per second; CPU and memory are extra" };
  },
  async up(c, s) {
    const env = Object.fromEntries(Object.entries(s.secrets).map(([k, v]) => [PREFIX + k, v]));
    await c.withFile(`${s.name}.py`, modalApp(s), (path) => tool(c, "Modal", "modal", ["deploy", path], { how, env, secrets: Object.values(s.secrets) }));
    return { id: s.name };
  },
  async status(c, id) {
    const out = await tool(c, "Modal", "modal", ["app", "list", "--json"], { how });
    const rows = JSON.parse(out) as Record<string, string>[];
    const row = rows.find((r) => Object.values(r).includes(id));
    const state = row ? String(row.State ?? row.state ?? "unknown") : "deleted";
    return { state, running: /deployed|running/i.test(state) };
  },
  async down(c, id) {
    await tool(c, "Modal", "modal", ["app", "stop", "--yes", id], { how }).catch((e: CloudError) => {
      if (!/not find|not found|no app/i.test(e.message)) throw e;
    });
  },
};
