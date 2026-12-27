/**
 * Who makes each model, for the maker logo beside its name (the Models page, the fit checker, the docs model table and
 * the model pickers). The logo files are self-hosted in public/logos/makers/ (public/logos/SOURCES.md says where each
 * came from); a maker without an official mark we can use gets a neutral monogram instead.
 */

export interface Maker {
  /** The maker's name: the logo's alt text. */
  name: string;
  /** /logos/makers/<logo>.svg (or the .png named), or null for the monogram. */
  logo: string | null;
  /** One or two letters for the monogram. */
  initials: string;
}

/** Hugging Face organisation (the part of a model id before the slash) -> maker. */
const MAKERS: Record<string, { name: string; logo?: string; initials?: string }> = {
  qwen: { name: "Qwen (Alibaba)", logo: "qwen" },
  google: { name: "Google", logo: "gemma" },
  "meta-llama": { name: "Meta", logo: "meta" },
  "meta-models": { name: "Meta", logo: "meta" },
  mistralai: { name: "Mistral AI", logo: "mistral" },
  "deepseek-ai": { name: "DeepSeek", logo: "deepseek" },
  moonshotai: { name: "Moonshot AI (Kimi)", logo: "kimi" },
  "zai-org": { name: "Z.ai (Zhipu)", logo: "zai" },
  thudm: { name: "Z.ai (Zhipu)", logo: "zai" },
  minimaxai: { name: "MiniMax", logo: "minimax" },
  nvidia: { name: "NVIDIA", logo: "nvidia" },
  microsoft: { name: "Microsoft", logo: "microsoft" },
  "ibm-granite": { name: "IBM", logo: "ibm" },
  tencent: { name: "Tencent", logo: "tencent" },
  xiaomimimo: { name: "Xiaomi MiMo", logo: "xiaomi-mimo" },
  // The word itself stays out of CUSP labels (owner, 2026-12-24): the organisation as it appears in the model id.
  openai: { name: "openai", logo: "openai" },
  huggingfacetb: { name: "Hugging Face", logo: "huggingface" },
  liquidai: { name: "Liquid AI", logo: "liquid" },
  baidu: { name: "Baidu", logo: "baidu" },
  inclusionai: { name: "inclusionAI", logo: "ling" },
  // No SVG mark published: the organisation's own Hugging Face avatar, self-hosted as a 64 px PNG.
  thinkingmachines: { name: "Thinking Machines", logo: "thinkingmachines.png" },
  "prism-ml": { name: "PrismML", logo: "prism-ml.png" },
  openbmb: { name: "OpenBMB", logo: "openbmb.png" },
  nanbeige: { name: "Nanbeige", logo: "nanbeige.png" },
  "ornith-ai": { name: "Ornith", logo: "ornith.png" },
  primeintellect: { name: "Prime Intellect", logo: "primeintellect.png" },
  ifm: { name: "IFM", logo: "ifm.png" },
};

const logoPath = (logo: string) => `/logos/makers/${logo.includes(".") ? logo : `${logo}.svg`}`;

const initialsOf = (s: string) => {
  const words = s.split(/[^A-Za-z0-9]+/).filter(Boolean);
  return ((words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? "?").slice(0, 2)) || "?").toUpperCase();
};

/** The maker of a model id (`org/model`); an unknown org (a community model's handle) gets a monogram of its name. */
export function makerOf(id: string, author?: string | null): Maker {
  const org = (id.includes("/") ? id.split("/")[0]! : (author ?? id)).toLowerCase();
  const m = MAKERS[org];
  if (m) return { name: m.name, logo: m.logo ? logoPath(m.logo) : null, initials: m.initials ?? initialsOf(m.name) };
  const name = author || org;
  return { name, logo: null, initials: initialsOf(name) };
}

/** Every logo file the map names (a test checks each exists). */
export const MAKER_LOGOS: string[] = [...new Set(Object.values(MAKERS).flatMap((m) => (m.logo ? [logoPath(m.logo)] : [])))];

/** The Hugging Face organisations the map names (a test checks every catalogue model's is one of them). */
export const MAKER_ORGS: ReadonlySet<string> = new Set(Object.keys(MAKERS));
