/**
 * Open-weight models the local market lists. Spot prices are illustrative
 * demo values in USDC per 1M tokens, not quotes. The Llama price matches the
 * product doc's worked example ($0.40 spot).
 */
export type ModelInfo = {
  name: string;
  /** Who publishes the open weights. */
  developer: string;
  /** Short code used in claim token symbols. */
  code: string;
  spot: number;
  /** Chart colour (template accent family). */
  color: string;
};

export const MODELS: ModelInfo[] = [
  { name: "Llama 3.3 70B", developer: "Meta", code: "L70", spot: 0.4, color: "rgb(58, 141, 222)" },
  { name: "Qwen3 32B", developer: "Qwen (Alibaba)", code: "Q32", spot: 0.28, color: "rgb(124, 119, 240)" },
  { name: "DeepSeek V3.1", developer: "DeepSeek", code: "DS3", spot: 0.9, color: "rgb(236, 107, 94)" },
  { name: "gpt-oss-120b", developer: "OpenAI", code: "G120", spot: 0.35, color: "rgb(98, 186, 84)" },
  { name: "Mistral Small 3.2", developer: "Mistral AI", code: "MS3", spot: 0.2, color: "rgb(240, 170, 0)" },
];

const registered = new Map<string, ModelInfo>();

/**
 * Chain mode reads models from the on-chain registry: give each one outside the local catalog a
 * palette colour, in registry order, so two models never share a colour until the palette runs out.
 */
export function registerModels(names: string[]) {
  for (const name of names) {
    if (registered.has(name) || MODELS.some((m) => m.name === name)) continue;
    const color = MODELS[registered.size % MODELS.length].color;
    registered.set(name, { name, developer: "Unknown", code: "X", spot: 0.3, color });
  }
}

export function modelInfo(name: string): ModelInfo {
  return MODELS.find((m) => m.name === name) ?? registered.get(name) ?? { name, developer: "Unknown", code: "X", spot: 0.3, color: "rgb(104,104,104)" };
}

/**
 * Whether a model's outputs can be checked today. Only the labelled stub models (deterministic, `cusp-stub/…`) can be
 * compared with a reference output. Real models get no output check until statistical verification ships, so their
 * spot-check component reads "not verified" and counts as the neutral 50% the program uses when no checks ran.
 * Mirrors `outputVerification` in @cusp/sdk.
 */
export function outputVerified(model: string): boolean {
  return model.startsWith("cusp-stub/");
}

/** A provider's spot checks mean something only when every model it serves can be checked. */
export function spotChecksApply(models: string[]): boolean {
  return models.length > 0 && models.every(outputVerified);
}
