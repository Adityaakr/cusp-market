/**
 * The launch catalogue: the open-weight models that carry volume in December 2026, plus one model the big
 * clouds dropped, kept as the continuity example.
 *
 * Two kinds of number live here, and the UI must never mix them up:
 *
 * - `reference`: a real list price, per 1M tokens, copied from a named provider's public pricing page on a
 *   stated date. It is reference data about the outside market. No CUSP provider has quoted it.
 *   Sources: Together AI's pricing page, checked 2026-12-12 (supply research §2b), and DeepInfra for Llama 3.3
 *   70B (market research §4.2). Null when no list price was recorded.
 * - `spot`: the single per-1M-token price the local demo market and the provider form use as a default. It is
 *   the reference card blended at 3 input tokens to 1 output token (`blendedSpot`), or an illustrative value
 *   when there is no reference (`spotIsIllustrative`). The on-chain claim unit is still one undifferentiated
 *   token; the per-meter rate card waits for the claim-unit decision (K6).
 *
 * Model names, repos and licences follow the Hugging Face API, checked 2026-12-12.
 */
export type RateCard = {
  /** USDC per 1M input tokens. */
  input: number;
  /** USDC per 1M cached input tokens; null when the source did not list one. */
  cachedInput: number | null;
  /** USDC per 1M output tokens. */
  output: number;
};

export type ReferencePrice = RateCard & {
  /** Who publishes this list price. */
  source: string;
  /** When it was read, YYYY-MM-DD. */
  checked: string;
  /** Precision the source states, when it states one. */
  precision?: string;
};

/** `serving`: carries volume now. `retired-elsewhere`: removed from big-cloud self-serve; the continuity story. */
export type CatalogStatus = "serving" | "retired-elsewhere";

export type ModelInfo = {
  name: string;
  /** Who publishes the open weights. */
  developer: string;
  /** Hugging Face repo of the weights. */
  repo: string;
  /** Licence tag on Hugging Face. */
  licence: string;
  /** Short code used in claim token symbols. */
  code: string;
  status: CatalogStatus;
  /** One plain sentence on why the model is in the catalogue. */
  note: string;
  reference: ReferencePrice | null;
  /** USDC per 1M tokens for the demo market and form defaults; see the file comment. */
  spot: number;
  /** True when `spot` is not derived from a reference price. */
  spotIsIllustrative: boolean;
  /** Chart colour (template accent family). */
  color: string;
};

/** Input-to-output mix used to blend a rate card into one per-token price. */
export const BLEND_INPUT_PER_OUTPUT = 3;

/** One per-1M-token price from a rate card at 3 input tokens to 1 output token, rounded to 6 places. */
export function blendedSpot(card: Pick<RateCard, "input" | "output">, inputPerOutput = BLEND_INPUT_PER_OUTPUT): number {
  return Math.round(((card.input * inputPerOutput + card.output) / (inputPerOutput + 1)) * 1e6) / 1e6;
}

const together = (input: number, cachedInput: number | null, output: number): ReferencePrice => ({
  input,
  cachedInput,
  output,
  source: "Together AI list price",
  checked: "2026-12-12",
});

type Entry = Omit<ModelInfo, "spot" | "spotIsIllustrative"> & { illustrativeSpot?: number };

const ENTRIES: Entry[] = [
  {
    name: "DeepSeek V4.1 Flash 1017",
    developer: "DeepSeek",
    repo: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
    licence: "mit",
    code: "DSF",
    status: "serving",
    note: "The most-used open-weight model by tokens in December 2026.",
    reference: together(0.3, 0.006, 1.2),
    color: "rgb(236, 107, 94)",
  },
  {
    name: "GLM-5.3",
    developer: "Z.ai",
    repo: "zai-org/GLM-5.3",
    licence: "glm-5.3",
    code: "GLM",
    status: "serving",
    note: "Its maker’s coding plan passed 242,000 paying developers, then capped new sign-ups at 20% of demand for lack of compute.",
    reference: together(1.26, null, 3.96),
    color: "rgb(58, 141, 222)",
  },
  {
    name: "Kimi K3.1 Pro",
    developer: "Moonshot AI",
    repo: "moonshotai/Kimi-K3.1-Pro",
    licence: "kimi-k3.1-pro",
    code: "KIM",
    status: "serving",
    note: "Top-10 by weekly tokens. Its licence asks for attribution above a revenue threshold.",
    reference: together(2.0, 0.2, 10.0),
    color: "rgb(124, 119, 240)",
  },
  {
    name: "MiniMax M3.1 Flash",
    developer: "MiniMax",
    repo: "MiniMaxAI/MiniMax-M3.1-Flash",
    licence: "minimax-community",
    code: "MMX",
    status: "serving",
    note: "Top-10 by weekly tokens. Requires a “Built with MiniMax M3.1-Flash” notice.",
    reference: together(0.15, null, 0.6),
    color: "rgb(240, 170, 0)",
  },
  {
    name: "Nemotron 3 Ultra",
    developer: "NVIDIA",
    repo: "nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B",
    licence: "openmdw-1.1",
    code: "NEM",
    status: "serving",
    note: "Top-10 by weekly tokens under a permissive licence. No paid list price was recorded.",
    reference: null,
    illustrativeSpot: 0.6,
    color: "rgb(98, 186, 84)",
  },
  {
    name: "Llama 3.3 70B",
    developer: "Meta",
    repo: "meta-llama/Llama-3.3-70B-Instruct",
    licence: "llama3.3",
    code: "L70",
    status: "retired-elsewhere",
    note: "Removed from Together serverless on 2026-10-22 and from Groq self-serve on 2026-08-16. A block that names the weights keeps it available.",
    reference: { input: 0.1, cachedInput: null, output: 0.32, source: "DeepInfra list price", checked: "2026-12-12", precision: "FP8" },
    color: "rgb(150, 120, 90)",
  },
];

export const MODELS: ModelInfo[] = ENTRIES.map(({ illustrativeSpot, ...e }) => ({
  ...e,
  spot: e.reference ? blendedSpot(e.reference) : (illustrativeSpot ?? 0.3),
  spotIsIllustrative: !e.reference,
}));

const registered = new Map<string, ModelInfo>();

function unknownModel(name: string, color = "rgb(104,104,104)"): ModelInfo {
  return {
    name,
    developer: "Unknown",
    repo: "",
    licence: "",
    code: "X",
    status: "serving",
    note: "",
    reference: null,
    spot: 0.3,
    spotIsIllustrative: true,
    color,
  };
}

/**
 * Chain mode reads models from the on-chain registry: give each one outside the local catalog a
 * palette colour, in registry order, so two models never share a colour until the palette runs out.
 */
export function registerModels(names: string[]) {
  for (const name of names) {
    if (registered.has(name) || MODELS.some((m) => m.name === name)) continue;
    registered.set(name, unknownModel(name, MODELS[registered.size % MODELS.length].color));
  }
}

export function modelInfo(name: string): ModelInfo {
  return MODELS.find((m) => m.name === name) ?? registered.get(name) ?? unknownModel(name);
}

/** True for models served by the local stack's stub model servers (ids start with `cusp-stub/`). */
export function isStubModel(name: string): boolean {
  return name.startsWith("cusp-stub/");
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
