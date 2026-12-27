/**
 * What machine is this? The installer sizes the recommended model from it, and the node reports `gpuClass` in its
 * hello (docs/spec.md section 5). Every probe is a plain command with a short timeout, so a missing tool means
 * "unknown", never a crash.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { arch as osArch, cpus, platform as osPlatform, release, totalmem } from "node:os";

export type Os = "macos" | "linux" | "windows";
export type Accelerator = "apple" | "nvidia" | "amd" | "cpu";

export interface Gpu {
  vendor: "apple" | "nvidia" | "amd";
  name: string;
  /** Dedicated memory in MiB; for Apple silicon, the unified memory the GPU may use. */
  memoryMiB: number;
}

export interface Hardware {
  os: Os;
  arch: "arm64" | "x64";
  /** Windows Subsystem for Linux: Linux userland, Windows host. */
  wsl: boolean;
  cpuModel: string;
  cpuCores: number;
  ramMiB: number;
  gpus: Gpu[];
  accelerator: Accelerator;
  /** Memory a model can sit in: summed VRAM for a discrete GPU, a share of unified memory on Apple, else RAM. */
  modelMemoryMiB: number;
  /** `apple-m4-24gb`, `rtx-3090-24gb`, `cpu-64gb`, `phone-sm8650-12gb`: the spec's gpuClass format. */
  gpuClass: string;
  /** Set on a phone (Android, in Termux): it gets phone-size models only, and the node's phone safety settings. */
  phone?: PhoneInfo;
}

export interface PhoneInfo {
  platform: "android";
  /** The chip, as Android names it (`SM8650`, `MT6989`, `Tensor G4`), or null when it does not say. */
  soc: string | null;
  /** Nominal RAM in GB, as sold: 4, 6, 8, 12, 16 or 24 (the system reports a little less). */
  ramTierGB: number;
  termux: boolean;
}

/** Nominal phone RAM sizes; a phone reports a little under its size (a 12 GB phone shows about 11.2 GB). */
export const PHONE_RAM_TIERS = [4, 6, 8, 12, 16, 24];

export function phoneRamTier(ramMiB: number): number {
  const gb = ramMiB / 1024;
  return PHONE_RAM_TIERS.find((t) => gb <= t * 1.02) ?? Math.ceil(gb);
}

/**
 * Memory a phone can give a model. Android keeps the system, the launcher and recent apps resident and kills a
 * process that takes too much, so a model gets a bit under half of the RAM.
 */
export function phoneModelShare(ramMiB: number): number {
  return Math.floor(ramMiB * 0.45);
}

/** Run a command and return stdout, or null on any failure or timeout. */
export type Run = (cmd: string, args: string[]) => Promise<string | null>;

export const run: Run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 4_000, maxBuffer: 1 << 20 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });

export interface Probe {
  platform: NodeJS.Platform;
  arch: string;
  osRelease: string;
  cpuModel: string;
  cpuCores: number;
  ramBytes: number;
  run: Run;
  readText: (path: string) => Promise<string | null>;
  /** Environment variables (Termux sets TERMUX_VERSION and a PREFIX under com.termux). */
  env?: Record<string, string | undefined>;
}

export function localProbe(): Probe {
  const c = cpus();
  return {
    platform: osPlatform(),
    arch: osArch(),
    osRelease: release(),
    cpuModel: c[0]?.model?.trim() ?? "unknown",
    cpuCores: c.length,
    ramBytes: totalmem(),
    run,
    readText: (p) => readFile(p, "utf8").catch(() => null),
    env: process.env,
  };
}

/** `MemTotal:  11534336 kB` from /proc/meminfo, in MiB. */
export function parseMeminfo(text: string | null): number | null {
  const m = /^MemTotal:\s+(\d+)\s*kB/m.exec(text ?? "");
  return m ? Math.round(Number(m[1]) / 1024) : null;
}

/** The SoC from `Hardware : Qualcomm Technologies, Inc SM8650` in /proc/cpuinfo, when the kernel says. */
export function socFromCpuinfo(text: string | null): string | null {
  const m = /^Hardware\s*:\s*(.+)$/m.exec(text ?? "");
  if (!m) return null;
  const v = m[1]!.trim();
  return /\b(SM\d{4}|MT\d{4}|SDM\d{3,4})\b/i.exec(v)?.[1]?.toUpperCase() ?? v;
}

async function detectPhone(p: Probe): Promise<PhoneInfo | null> {
  const env = p.env ?? {};
  const termux = !!env.TERMUX_VERSION || /com\.termux/.test(env.PREFIX ?? "");
  if (p.platform !== "android" && !termux) return null;
  const prop = async (k: string) => ((await p.run("getprop", [k])) ?? "").trim() || null;
  const ramMiB = parseMeminfo(await p.readText("/proc/meminfo")) ?? Math.round(p.ramBytes / 1048576);
  const soc = (await prop("ro.soc.model")) ?? socFromCpuinfo(await p.readText("/proc/cpuinfo")) ?? (await prop("ro.board.platform"));
  return { platform: "android", soc, ramTierGB: phoneRamTier(ramMiB), termux };
}

/** Parse `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`. */
export function parseNvidiaSmi(out: string): Gpu[] {
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const i = l.lastIndexOf(",");
      return { vendor: "nvidia" as const, name: l.slice(0, i).trim(), memoryMiB: Number(l.slice(i + 1).trim()) };
    })
    .filter((g) => g.name && Number.isFinite(g.memoryMiB) && g.memoryMiB > 0);
}

/** Parse `rocm-smi --showmeminfo vram --showproductname --json` (shape varies by version; read what is there). */
export function parseRocmSmi(out: string): Gpu[] {
  try {
    const j = JSON.parse(out) as Record<string, Record<string, string>>;
    return Object.entries(j)
      .filter(([k]) => k.startsWith("card"))
      .map(([, v]) => {
        const total = Number(v["VRAM Total Memory (B)"] ?? 0);
        const name = v["Card Series"] ?? v["Card series"] ?? v["Card model"] ?? "AMD GPU";
        return { vendor: "amd" as const, name: String(name).trim(), memoryMiB: Math.round(total / 1048576) };
      })
      .filter((g) => g.memoryMiB > 0);
  } catch {
    return [];
  }
}

/** `Apple M4 Pro` → `m4-pro`; anything else → null. */
export function appleChip(cpuBrand: string): string | null {
  const m = /Apple (M\d+)(?: (Pro|Max|Ultra))?/i.exec(cpuBrand);
  return m ? [m[1], m[2]].filter(Boolean).join("-").toLowerCase() : null;
}

/** `NVIDIA GeForce RTX 3090` → `rtx-3090`; `NVIDIA H100 80GB HBM3` → `h100`; `Tesla T4` → `t4`. */
export function gpuSlug(name: string): string {
  const s = name
    .replace(/NVIDIA|GeForce|Tesla|AMD|Radeon|Corporation|\(R\)|\(TM\)/gi, " ")
    .replace(/\b\d+\s?GB\b|\bHBM\d?e?\b|\bPCIe\b|\bSXM\d?\b/gi, " ")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "gpu";
}

const gb = (mib: number) => Math.max(1, Math.round(mib / 1024));

/**
 * How much of Apple unified memory a model can use. macOS caps GPU-wired memory at about two thirds on smaller
 * machines and three quarters on larger ones; the rest is the OS and apps.
 */
export function appleModelShare(ramMiB: number): number {
  return Math.floor(ramMiB * (ramMiB > 36 * 1024 ? 0.75 : 0.66));
}

export async function detectHardware(p: Probe = localProbe()): Promise<Hardware> {
  const phone = await detectPhone(p);
  if (phone) {
    // Android: a Linux userland (Termux) on a phone chip. Models run on the CPU (llama.cpp, Ollama) in a share of RAM.
    const ramMiB = parseMeminfo(await p.readText("/proc/meminfo")) ?? Math.round(p.ramBytes / 1048576);
    const soc = phone.soc ? gpuSlug(phone.soc) : "android";
    return { os: "linux", arch: p.arch === "arm64" ? "arm64" : "x64", wsl: false, cpuModel: phone.soc ?? p.cpuModel, cpuCores: p.cpuCores, ramMiB, gpus: [], accelerator: "cpu", modelMemoryMiB: phoneModelShare(ramMiB), gpuClass: `phone-${soc}-${phone.ramTierGB}gb`, phone };
  }
  const os: Os = p.platform === "darwin" ? "macos" : p.platform === "win32" ? "windows" : "linux";
  const arch = p.arch === "arm64" ? "arm64" : "x64";
  const ramMiB = Math.round(p.ramBytes / 1048576);
  let wsl = false;
  if (os === "linux") {
    const v = (await p.readText("/proc/version")) ?? p.osRelease;
    wsl = /microsoft|wsl/i.test(v);
  }

  let cpuModel = p.cpuModel;
  const gpus: Gpu[] = [];
  if (os === "macos") {
    const brand = (await p.run("sysctl", ["-n", "machdep.cpu.brand_string"]))?.trim();
    if (brand) cpuModel = brand;
    if (arch === "arm64") gpus.push({ vendor: "apple", name: cpuModel, memoryMiB: appleModelShare(ramMiB) });
  } else {
    const nv = await p.run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
    if (nv) gpus.push(...parseNvidiaSmi(nv));
    if (!gpus.length) {
      const amd = await p.run("rocm-smi", ["--showmeminfo", "vram", "--showproductname", "--json"]);
      if (amd) gpus.push(...parseRocmSmi(amd));
    }
  }

  const accelerator: Accelerator = gpus.length ? gpus[0].vendor : "cpu";
  const modelMemoryMiB =
    accelerator === "cpu" ? Math.floor(ramMiB * 0.6) : gpus.reduce((s, g) => s + g.memoryMiB, 0);

  let gpuClass: string;
  if (accelerator === "apple") gpuClass = `apple-${appleChip(cpuModel) ?? "silicon"}-${gb(ramMiB)}gb`;
  else if (accelerator === "cpu") gpuClass = `cpu-${gb(ramMiB)}gb`;
  else {
    const g = gpus[0];
    const n = gpus.filter((x) => x.name === g.name).length;
    gpuClass = `${n > 1 ? `${n}x-` : ""}${gpuSlug(g.name)}-${gb(g.memoryMiB)}gb`;
  }

  return { os, arch, wsl, cpuModel, cpuCores: p.cpuCores, ramMiB, gpus, accelerator, modelMemoryMiB, gpuClass };
}

export function describeHardware(h: Hardware): string {
  if (h.phone) return `Android phone${h.phone.termux ? " (Termux)" : ""}, ${h.phone.soc ?? "unknown chip"}, ${h.cpuCores} cores, ${h.phone.ramTierGB} GB RAM; about ${gb(h.modelMemoryMiB)} GB for a model`;
  const where = h.os === "linux" && h.wsl ? "Windows (WSL)" : h.os === "macos" ? "macOS" : h.os === "windows" ? "Windows" : "Linux";
  const accel =
    h.accelerator === "cpu"
      ? "no supported GPU found, CPU only"
      : h.gpus.map((g) => `${g.name} (${gb(g.memoryMiB)} GB${g.vendor === "apple" ? " usable unified memory" : ""})`).join(", ");
  return `${where} ${h.arch}, ${h.cpuCores} cores, ${gb(h.ramMiB)} GB RAM; ${accel}`;
}
