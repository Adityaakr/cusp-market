/**
 * What machine this is, for the receipt's `gpuClass` and the capacity estimate. Best effort: every probe is optional
 * and a failure means "unknown", never an error.
 */
import { execFileSync } from "node:child_process";
import { cpus, platform, totalmem } from "node:os";

export interface Hardware {
  platform: NodeJS.Platform;
  cpu: string;
  ramGb: number;
  gpus: { name: string; vramGb: number }[];
  /** Apple silicon shares RAM with the GPU. */
  unifiedMemory: boolean;
  gpuClass: string | null;
  /** How multiple GPUs talk: NVLink makes tensor parallelism worth it; over PCIe, run replicas. */
  interconnect?: "nvlink" | "pcie" | null;
}

const run = (cmd: string, args: string[]): string | null => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
  } catch {
    return null;
  }
};

const slug = (s: string) => s.toLowerCase().replace(/\(r\)|\(tm\)|nvidia|geforce|corporation/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export function gpuClassOf(h: Pick<Hardware, "cpu" | "ramGb" | "gpus" | "unifiedMemory">): string | null {
  if (h.gpus.length) {
    const g = h.gpus[0]!;
    const n = h.gpus.length > 1 ? `${h.gpus.length}x-` : "";
    return `${n}${slug(g.name)}-${Math.round(g.vramGb)}gb`;
  }
  if (h.unifiedMemory) return `${slug(h.cpu)}-${Math.round(h.ramGb)}gb`;
  return null;
}

export function detectHardware(): Hardware {
  const p = platform();
  const ramGb = totalmem() / 2 ** 30;
  let cpu = cpus()[0]?.model ?? "unknown";
  let unifiedMemory = false;
  const gpus: Hardware["gpus"] = [];
  if (p === "darwin") {
    cpu = run("sysctl", ["-n", "machdep.cpu.brand_string"]) ?? cpu;
    unifiedMemory = /^Apple /.test(cpu);
  }
  const smi = run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
  if (smi) {
    for (const line of smi.split("\n")) {
      const [name, mib] = line.split(",").map((s) => s.trim());
      if (name && mib && Number.isFinite(Number(mib))) gpus.push({ name, vramGb: Number(mib) / 1024 });
    }
  }
  let interconnect: Hardware["interconnect"] = null;
  if (gpus.length > 1) interconnect = /\bNV\d+\b/.test(run("nvidia-smi", ["topo", "-m"]) ?? "") ? "nvlink" : "pcie";
  const h = { platform: p, cpu, ramGb, gpus, unifiedMemory };
  return { ...h, gpuClass: gpuClassOf(h), interconnect };
}
