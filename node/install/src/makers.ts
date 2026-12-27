/**
 * Who makes each catalogue model, by its organisation, for `models info`. The node keeps its own copy because the
 * node's image and binaries are built from node/ and sdk/ alone; lib/cusp/makers.test.mts checks it names every maker
 * the way the site's map (lib/cusp/makers.ts) does.
 */
export const MAKER_NAMES: Record<string, string> = {
  qwen: "Qwen (Alibaba)",
  google: "Google",
  "meta-llama": "Meta",
  "meta-models": "Meta",
  mistralai: "Mistral AI",
  "deepseek-ai": "DeepSeek",
  moonshotai: "Moonshot AI (Kimi)",
  "zai-org": "Z.ai (Zhipu)",
  thudm: "Z.ai (Zhipu)",
  minimaxai: "MiniMax",
  nvidia: "NVIDIA",
  microsoft: "Microsoft",
  "ibm-granite": "IBM",
  tencent: "Tencent",
  xiaomimimo: "Xiaomi MiMo",
  openai: "openai",
  huggingfacetb: "Hugging Face",
  liquidai: "Liquid AI",
  baidu: "Baidu",
  inclusionai: "inclusionAI",
  thinkingmachines: "Thinking Machines",
  "prism-ml": "PrismML",
  openbmb: "OpenBMB",
  nanbeige: "Nanbeige",
  "ornith-ai": "Ornith",
  primeintellect: "Prime Intellect",
  ifm: "IFM",
};

/** The maker of `org/model`; an organisation not in the map is named as it is. */
export function makerName(id: string): string {
  const org = id.includes("/") ? id.split("/")[0]! : id;
  return MAKER_NAMES[org.toLowerCase()] ?? org;
}
