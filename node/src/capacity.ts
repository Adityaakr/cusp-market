/** How many requests to accept at once. The engine's own parallel slots win when it reports them. */
import type { EngineProbe } from "./engines/types";
import type { Hardware } from "./hardware";

export function estimateCapacity(p: Pick<EngineProbe, "kind" | "slots">, hw: Pick<Hardware, "ramGb" | "gpus">): { capacity: number; why: string } {
  if (p.slots && p.slots > 0) return { capacity: p.slots, why: `${p.kind} reports ${p.slots} parallel slots` };
  const vram = hw.gpus.reduce((s, g) => s + g.vramGb, 0);
  switch (p.kind) {
    case "vllm":
    case "sglang": {
      // Continuous batching: concurrency is cheap; leave headroom for long contexts.
      const c = vram >= 70 ? 32 : vram >= 40 ? 16 : 8;
      return { capacity: c, why: `${p.kind} batches continuously; ${Math.round(vram)} GB VRAM` };
    }
    case "ollama": {
      const c = hw.ramGb >= 16 || vram >= 16 ? 4 : 1;
      return { capacity: c, why: `Ollama's default parallelism for ${Math.round(Math.max(hw.ramGb, vram))} GB (set OLLAMA_NUM_PARALLEL to change it)` };
    }
    default:
      return { capacity: 1, why: `${p.kind} does not report its parallelism; one request at a time` };
  }
}
