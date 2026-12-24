/** The gateway catalogue entry for Qwen3 8B (api/src/catalog/models.ts), as `/v1/models` lists it. */
import type { CatalogueModel } from "../../src/catalog";

const QWEN8B_Q4 = "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6";
const QWEN8B_BF16 = "1b5a3500ad508a15737ea1b60c5bf157ed4fbbcd140a328713cb07c43dbac95e";

export const CATALOGUE: CatalogueModel[] = [
  {
    id: "qwen/qwen3-8b",
    contextLength: 32768,
    supports: { tools: true, json: true, reasoning: true },
    manifests: [
      { root: QWEN8B_BF16, repo: "Qwen/Qwen3-8B", commit: "b968826d9c46dd6066d109eabc6255188de91218", file: null, quantization: "bf16", base: null },
      { root: QWEN8B_Q4, repo: "Qwen/Qwen3-8B-GGUF", commit: "7c41481f57cb95916b40956ab2f0b139b296d974", file: "Qwen3-8B-Q4_K_M.gguf", quantization: "int4", base: QWEN8B_BF16 },
    ],
  },
];
