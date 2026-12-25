/** What to launch: one node, one model, one GPU type. Every provider turns the same spec into its own request. */
import { findModel } from "../../install/src/models";
import { NODE_VERSION } from "../../src/version";
import type { Gpu, ProviderId } from "./gpus";
import { GPU_MEMORY_UTILIZATION, shapeOf, type Sizing } from "./sizing";

/** The CUDA version of the vLLM release the GPU image is built on. A host with an older driver cannot run it. */
export const MIN_CUDA = "13.2";
/**
 * The published GPU image of this version (.github/workflows/node-gpu-image.yml). Publish the image before the release
 * whose command names it.
 */
export const GPU_IMAGE = `ghcr.io/adityaakr/cusp-node:${NODE_VERSION}-cuda`;
/** Extra disk on a whole machine: the system and driver, and the GPU image (10 GB to download, 34 GB unpacked). */
export const MACHINE_DISK_GB = 110;
export const HEALTH_PORT = 8080;

export interface LaunchSpec {
  /** Name at the provider, and of the local record: lower-case letters, digits and dashes. */
  name: string;
  image: string;
  gpu: Gpu;
  gpus: number;
  sizing: Sizing;
  /** Settings for the GPU image (node/cloud/docker/cusp-gpu-node.sh). */
  env: Record<string, string>;
  /** Same, but secret: the receipt key and HF_TOKEN. Never printed. */
  secrets: Record<string, string>;
  diskGb: number;
  region?: string;
  /** Overrides the provider's own instance type, where it has them. */
  instanceType?: string;
  /** Lambda: the SSH key registered with your account. */
  sshKey?: string;
  /** Runpod: use community hosts. */
  community?: boolean;
  /** io.net: hours to pay for up front. */
  hours?: number;
  /** Refuse anything dearer, USD per hour for the whole node. */
  maxPrice?: number;
}

export interface SpecOptions {
  name: string;
  image: string;
  provider: string;
  receiptKey: string;
  api?: string;
  hfToken?: string;
  sizing: Sizing;
}

export function buildSpec(o: SpecOptions): LaunchSpec {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(o.name)) throw new Error("--name: 2 to 41 lower-case letters, digits or dashes, starting with a letter");
  if (!/^[\w.-]+(:\d+)?(\/[\w.-]+)*(:[\w.-]+)?(@sha256:[0-9a-f]{64})?$/.test(o.image)) throw new Error(`--image ${o.image} is not a container image reference`);
  const s = o.sizing;
  const build = findModel(s.model)?.vllm;
  if (!build) throw new Error(`${s.model} has no pinned vLLM build`);
  if (!s.fits) throw new Error(`${s.model} does not fit: ${s.why}`);
  const spec: LaunchSpec = {
    name: o.name,
    image: o.image,
    gpu: s.gpu,
    gpus: s.gpus,
    sizing: s,
    env: {
      CUSP_PROVIDER: o.provider,
      VLLM_MODEL: build.repo,
      VLLM_REVISION: build.revision,
      VLLM_MAX_MODEL_LEN: String(s.maxModelLen),
      VLLM_GPU_MEMORY_UTILIZATION: GPU_MEMORY_UTILIZATION.toFixed(2),
      VLLM_TENSOR_PARALLEL: String(s.gpus),
      ...(build.toolParser ? { VLLM_TOOL_PARSER: build.toolParser } : {}),
      CUSP_CAPACITY: String(s.capacity),
      ...(o.api ? { CUSP_API: o.api } : {}),
    },
    secrets: { CUSP_RECEIPT_KEY: o.receiptKey, ...(o.hfToken ? { HF_TOKEN: o.hfToken } : {}) },
    // Weights once, vLLM's compile cache, logs, and room for the image's writable layer.
    diskGb: Math.ceil((shapeOf(s.model)!.weightBytes / 1e9) * 1.25) + 30,
  };
  // Providers take these in env files, Docker flags and YAML. Refuse what any of them could misread.
  for (const [k, v] of Object.entries({ ...spec.env, ...spec.secrets })) if (!/^[\x21-\x7e]+$/.test(v) || /["'`$\\]/.test(v)) throw new Error(`${k} contains a space, quote or other character that a provider could misread`);
  return spec;
}

export const allEnv = (s: LaunchSpec): Record<string, string> => ({ ...s.env, ...s.secrets });

/** The provider's name for this GPU, or a clear refusal. */
export function gpuName(s: LaunchSpec, p: ProviderId): string {
  const n = s.gpu.names[p];
  if (!n) throw new Error(`${s.gpu.label} is not offered by ${p}, or we have not checked; see \`cusp-node cloud gpus\``);
  return n;
}
