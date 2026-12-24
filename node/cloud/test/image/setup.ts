/**
 * Runs the first-boot script (src/userdata.ts) in an Ubuntu container with stand-ins for apt, Docker, systemd and the
 * NVIDIA tools: once on a bare machine, once on one that has everything, and once where the driver needs a reboot.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

import { userData } from "../../src/userdata";

const IMAGE = "registry.example/cusp-gpu-node:1";
const KEY = JSON.stringify(Array.from({ length: 64 }, (_, i) => i));

/** Each stand-in logs its command line; some create the command the real one would install. */
const STUBS = String.raw`
set -e
mkdir -p /stub /have; : >/log
stub() { printf '#!/bin/bash\necho "%s $*" >>/log\n%s\n' "$1" "$2" >"/stub/$1"; chmod +x "/stub/$1"; }
stub apt-get 'case "$*" in *docker.io*) cp /have/docker /stub/;; *nvidia-container-toolkit*) cp /have/nvidia-ctk /stub/;; *nvidia-utils-580-server*) cp /have/nvidia-smi /stub/;; esac'
stub ubuntu-drivers ''
stub dpkg-query 'echo nvidia-kernel-common-580-server; echo nvidia-headless-no-dkms-535-server'
stub modprobe 'exit '"$MODPROBE_EXIT"
stub systemctl ''
stub curl 'echo "deb https://nvidia.github.io/x /"'
stub gpg 'cat >/dev/null'
stub reboot ''
stub sleep ''
stub docker ''; stub nvidia-ctk ''; stub nvidia-smi ''
mv /stub/docker /stub/nvidia-ctk /stub/nvidia-smi /have/
if [ "$READY" = 1 ]; then cp /have/* /stub/; fi
mkdir -p /etc/apt/sources.list.d /usr/share/keyrings /etc/cron.d /etc/systemd/system
export PATH=/stub:$PATH
cat >/setup.sh
bash /setup.sh >/out 2>&1 || { cat /out; exit 1; }
echo "MODE $(stat -c '%a' /etc/cusp/node.env) $(stat -c '%a' /etc/cusp)"
echo "ENV $(tr '\n' ' ' </etc/cusp/node.env)"
grep -q 'CUSP_RECEIPT_KEY\|\[0,1,2' /out /var/log/cusp-setup.log && echo LEAK
[ -f /etc/cron.d/cusp-first-run ] && echo CRON
[ -x /usr/local/sbin/cusp-node-update ] && /usr/local/sbin/cusp-node-update
cat /log
`;

function boot(env: Record<string, string>, script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const c = spawn("docker", ["run", "--rm", "-i", ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]), "ubuntu:24.04", "bash", "-c", STUBS]);
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`setup failed (${code}):\n${out}`))));
    c.stdin.end(script);
  });
}

const settings = { image: IMAGE, env: { CUSP_PROVIDER: "wallet", VLLM_MODEL: "Qwen/Qwen3-8B" }, secrets: { CUSP_RECEIPT_KEY: KEY } };
const script = userData(settings);

const [bare, ready, reboot, updating] = await Promise.all([
  boot({ READY: "0", MODPROBE_EXIT: "0" }, script),
  boot({ READY: "1", MODPROBE_EXIT: "0" }, script),
  boot({ READY: "0", MODPROBE_EXIT: "1" }, script),
  boot({ READY: "1", MODPROBE_EXIT: "0" }, userData(settings, { autoUpdate: true })),
]);

for (const [name, out] of Object.entries({ bare, ready, reboot, updating })) {
  assert.match(out, /^MODE 600 700$/m, `${name}: only root can read the settings`);
  assert.ok(out.includes(`ENV CUSP_PROVIDER=wallet VLLM_MODEL=Qwen/Qwen3-8B CUSP_RECEIPT_KEY=${KEY} \n`), out);
  assert.doesNotMatch(out, /^LEAK$/m, `${name}: the key is not in the log`);
}
const RUN = /^docker run -d --name cusp-node --restart unless-stopped --gpus all --ipc=host --stop-timeout 60 --env-file \/etc\/cusp\/node\.env -v \/var\/lib\/cusp:\/data -p 127\.0\.0\.1:8080:8080 .*registry\.example\/cusp-gpu-node:1$/m;
assert.match(bare, /^apt-get .*install -y nvidia-utils-580-server$/m, "the newest installed driver series");
assert.match(bare, /^apt-get .*install -y docker\.io$/m);
assert.match(bare, /^nvidia-ctk runtime configure --runtime=docker$/m);
assert.match(bare, RUN);
console.log("✓ a bare Ubuntu machine gets the driver, Docker and the toolkit, then the node");
assert.doesNotMatch(ready, /^apt-get/m);
assert.match(ready, RUN);
console.log("✓ a machine that has them only gets the node");
assert.match(reboot, /^CRON$/m);
assert.match(reboot, /^reboot/m);
assert.doesNotMatch(reboot, RUN);
console.log("✓ a driver that needs a reboot starts the node after it");
assert.match(updating, /^systemctl enable --now cusp-node-update\.timer$/m);
assert.match(updating, /^docker pull -q registry\.example\/cusp-gpu-node:1$/m);
console.log("✓ the updater is installed and runs");
console.log("setup script: all checks passed");
