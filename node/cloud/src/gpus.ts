/** GPUs worth renting for the catalogue's models, and what each provider calls them. */

export const PROVIDERS = ["runpod", "vast", "lambda", "modal", "aws", "gcp", "akash", "ionet"] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export interface Gpu {
  /** What `--gpu` takes. */
  id: string;
  label: string;
  /** Usable memory of one GPU, about what `nvidia-smi` reports (less than the label on cards with ECC on). */
  memoryGiB: number;
  /** Each provider's own name for it. A provider that is missing does not offer it, or we have not checked. */
  names: Partial<Record<ProviderId, string>>;
}

export const GPUS: Gpu[] = [
  { id: "l4", label: "NVIDIA L4 24 GB", memoryGiB: 22.5, names: { runpod: "NVIDIA L4", modal: "L4", aws: "g6.2xlarge", gcp: "g2-standard-8" } },
  { id: "a10", label: "NVIDIA A10 24 GB", memoryGiB: 22.5, names: { modal: "A10", lambda: "gpu_1x_a10", aws: "g5.2xlarge" } },
  { id: "rtx3090", label: "NVIDIA RTX 3090 24 GB", memoryGiB: 24, names: { runpod: "NVIDIA GeForce RTX 3090", vast: "RTX 3090", akash: "rtx3090" } },
  { id: "rtx4090", label: "NVIDIA RTX 4090 24 GB", memoryGiB: 24, names: { runpod: "NVIDIA GeForce RTX 4090", vast: "RTX 4090", akash: "rtx4090", ionet: "RTX 4090" } },
  { id: "rtx5090", label: "NVIDIA RTX 5090 32 GB", memoryGiB: 31.8, names: { runpod: "NVIDIA GeForce RTX 5090", vast: "RTX 5090" } },
  { id: "a6000", label: "NVIDIA RTX A6000 48 GB", memoryGiB: 48, names: { runpod: "NVIDIA RTX A6000", vast: "RTX A6000", lambda: "gpu_1x_a6000" } },
  { id: "l40s", label: "NVIDIA L40S 48 GB", memoryGiB: 45, names: { runpod: "NVIDIA L40S", vast: "L40S", modal: "L40S", aws: "g6e.2xlarge", ionet: "L40S" } },
  { id: "a100-80gb", label: "NVIDIA A100 80 GB", memoryGiB: 80, names: { runpod: "NVIDIA A100-SXM4-80GB", vast: "A100 SXM4", modal: "A100-80GB", akash: "a100" } },
  { id: "h100", label: "NVIDIA H100 80 GB", memoryGiB: 79.6, names: { runpod: "NVIDIA H100 80GB HBM3", vast: "H100 SXM", lambda: "gpu_1x_h100_sxm5", modal: "H100", aws: "p5.4xlarge", akash: "h100", ionet: "H100 SXM" } },
  { id: "rtxpro6000", label: "NVIDIA RTX PRO 6000 96 GB", memoryGiB: 95.6, names: { runpod: "NVIDIA RTX PRO 6000 Blackwell Server Edition", modal: "RTX-PRO-6000", gcp: "g4-standard-48", akash: "pro6000se" } },
  { id: "h200", label: "NVIDIA H200 141 GB", memoryGiB: 140.4, names: { runpod: "NVIDIA H200", vast: "H200", modal: "H200", ionet: "H200" } },
];

export function findGpu(id: string): Gpu | undefined {
  const k = id.trim().toLowerCase().replace(/^nvidia[-_ ]/, "").replace(/[\s_-]/g, "");
  return GPUS.find((g) => g.id.replace(/-/g, "") === k);
}

/** List prices, USD per GPU-hour on demand, for planning. `cloud up` asks the provider for the live price where its API gives one. */
export const PRICES_AS_OF = "2026-12-24";
export const LIST_PRICES: Partial<Record<ProviderId, { source: string; usdPerHour: Record<string, number> }>> = {
  runpod: { source: "https://www.runpod.io/pricing", usdPerHour: { l4: 0.69, rtx3090: 0.5, rtx4090: 0.89, rtx5090: 1.39, a6000: 0.69, l40s: 1.09, "a100-80gb": 2.19, h100: 4.39, rtxpro6000: 2.69, h200: 5.29 } },
  lambda: { source: "https://lambda.ai/pricing", usdPerHour: { a10: 1.29, a6000: 1.09, h100: 4.89 } },
  modal: { source: "https://modal.com/pricing", usdPerHour: { l4: 0.74, a10: 0.99, l40s: 1.99, "a100-80gb": 2.69, h100: 4.29, rtxpro6000: 3.39, h200: 4.99 } },
  akash: { source: "https://akash.network/pricing/gpus (median)", usdPerHour: { rtx3090: 0.14, rtx4090: 0.34, "a100-80gb": 1.49, h100: 2.56, rtxpro6000: 2.38 } },
};

export const listPrice = (p: ProviderId, gpu: string): number | null => LIST_PRICES[p]?.usdPerHour[gpu] ?? null;
