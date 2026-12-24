/**
 * First-boot script for a rented virtual machine (Lambda, AWS, Google Cloud, or any Ubuntu server with an NVIDIA GPU).
 * It installs what is missing (NVIDIA driver, Docker, NVIDIA's container toolkit), then runs the GPU image under
 * Docker, which restarts it after a crash or a reboot. The Terraform module renders the same script.
 */
import { allEnv, HEALTH_PORT, type LaunchSpec } from "./spec";

export function userData(s: Pick<LaunchSpec, "image" | "env" | "secrets">, o: { autoUpdate?: boolean; dockerLogOptions?: string } = {}): string {
  return `#!/bin/bash
# CUSP provider node: first-boot setup. Log: /var/log/cusp-setup.log
set -euo pipefail
exec > >(tee -a /var/log/cusp-setup.log) 2>&1
export DEBIAN_FRONTEND=noninteractive

install -d -m 0700 /etc/cusp /var/lib/cusp
install -m 0600 /dev/null /etc/cusp/node.env
cat >/etc/cusp/node.env <<'CUSP_ENV'
${Object.entries(allEnv(s as LaunchSpec)).map(([k, v]) => `${k}=${v}`).join("\n")}
CUSP_ENV

retry() { for i in 1 2 3 4 5 6; do "$@" && return 0; echo "retry $i: $*"; sleep $((i * 10)); done; return 1; }
apt_get() { retry apt-get -o DPkg::Lock::Timeout=300 "$@"; }

if ! nvidia-smi >/dev/null 2>&1; then
  apt_get update
  apt_get install -y ubuntu-drivers-common "linux-headers-$(uname -r)"
  retry ubuntu-drivers install --gpgpu
  series=$(dpkg-query -W -f '\${Package}\\n' 'nvidia-*-server*' 2>/dev/null | grep -oE '[0-9]{3}' | sort -rn | head -1)
  apt_get install -y "nvidia-utils-\${series}-server"
  modprobe nvidia || { echo "driver installed; rebooting to load it"; NEED_REBOOT=1; }
fi

if ! command -v docker >/dev/null 2>&1; then
  apt_get update
  apt_get install -y docker.io
fi
if ! command -v nvidia-ctk >/dev/null 2>&1; then
  curl -fsSL --retry 5 https://nvidia.github.io/libnvidia-container/gpgkey | gpg --batch --yes --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
  curl -fsSL --retry 5 https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \\
    | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' >/etc/apt/sources.list.d/nvidia-container-toolkit.list
  apt_get update
  apt_get install -y nvidia-container-toolkit
fi
nvidia-ctk runtime configure --runtime=docker
systemctl enable docker
systemctl restart docker

cat >/usr/local/sbin/cusp-node-run <<'CUSP_RUN'
#!/bin/bash
# (Re)create the node's container. A stop drains open requests first.
set -euo pipefail
docker stop --time 60 cusp-node >/dev/null 2>&1 || true
docker rm cusp-node >/dev/null 2>&1 || true
docker run -d --name cusp-node --restart unless-stopped --gpus all --ipc=host --stop-timeout 60 \\
  --env-file /etc/cusp/node.env -v /var/lib/cusp:/data -p 127.0.0.1:${HEALTH_PORT}:${HEALTH_PORT} \\
  ${o.dockerLogOptions ?? "--log-driver local --log-opt max-size=50m --log-opt max-file=5"} \\
  ${s.image}
CUSP_RUN
chmod 0700 /usr/local/sbin/cusp-node-run
${
  o.autoUpdate
    ? `
# Daily: if the image tag points at a new build, drain and restart on it. A digest-pinned image never changes.
cat >/usr/local/sbin/cusp-node-update <<'CUSP_UPDATE'
#!/bin/bash
set -euo pipefail
docker pull -q ${s.image} >/dev/null
new=$(docker image inspect -f '{{.Id}}' ${s.image})
now=$(docker inspect -f '{{.Image}}' cusp-node 2>/dev/null || true)
[ "$new" = "$now" ] || /usr/local/sbin/cusp-node-run
CUSP_UPDATE
chmod 0700 /usr/local/sbin/cusp-node-update
cat >/etc/systemd/system/cusp-node-update.service <<'CUSP_UNIT'
[Unit]
Description=Update the CUSP node
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/cusp-node-update
CUSP_UNIT
cat >/etc/systemd/system/cusp-node-update.timer <<'CUSP_UNIT'
[Unit]
Description=Update the CUSP node daily
[Timer]
OnCalendar=daily
RandomizedDelaySec=6h
Persistent=true
[Install]
WantedBy=timers.target
CUSP_UNIT
systemctl daemon-reload
systemctl enable --now cusp-node-update.timer
`
    : ""
}
retry docker pull -q ${s.image}
if [ -n "\${NEED_REBOOT:-}" ]; then
  # The container starts after the reboot, once the driver is loaded.
  printf '%s\\n' '#!/bin/bash' '/usr/local/sbin/cusp-node-run && rm -f /etc/cron.d/cusp-first-run' >/usr/local/sbin/cusp-first-run
  chmod 0700 /usr/local/sbin/cusp-first-run
  echo '@reboot root /usr/local/sbin/cusp-first-run' >/etc/cron.d/cusp-first-run
  reboot
else
  /usr/local/sbin/cusp-node-run
fi
`;
}
