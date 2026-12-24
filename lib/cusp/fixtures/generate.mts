/**
 * Writes the app's sample data (lib/cusp/fixtures/*.json), shaped exactly like the gateway's responses
 * (lib/cusp/api-types.ts). Providers, prices and traffic are invented for the sample and the UI labels them so.
 * Receipts are real: signed with fixed sample keys through @cusp/sdk/receipt-v1, so the browser checks run on them
 * exactly as on live answers, and anchor proofs are built with the spec's Merkle rules (lib/cusp/merkle.ts).
 *
 * Run: node --import ./scripts/test/ts-resolve.mjs lib/cusp/fixtures/generate.mts
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { canonicalJson } from "@cusp/sdk/canonical";
import {
  countersign,
  publicKeyOf,
  receiptV1Hash,
  requestHashV1,
  responseHashV1,
  sha256Hex,
  signReceiptV1,
  type Ed25519Seed,
  type HashedRequest,
  type ReceiptV1,
  type SignedReceiptV1,
} from "@cusp/sdk/receipt-v1";

import type {
  AnchorProof,
  ApiAccount,
  ApiAdmission,
  ApiProviderActivity,
  ApiEndpoint,
  ApiGeneration,
  ApiKeyRow,
  ApiModel,
  ApiNetworkLedger,
  ApiNetworkStats,
  ApiProviderDetail,
  ApiProviderSummary,
  ApiStatus,
  ApiUsageRow,
  CuspMeta,
  DevVault,
  Incident,
  ScorePoint,
  Tier,
} from "../api-types.ts";
import { merkleProof, merkleRoot, receiptLeaf } from "../merkle.ts";

const OUT = fileURLToPath(new URL(".", import.meta.url));
/** Fixed clock so the files are reproducible: 2026-12-23 12:00 UTC. */
const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 86_400_000;
const FEE_BPS = 200;
const DEV_BPS = 100;

function key(name: string): Ed25519Seed {
  const hex = sha256Hex(`cusp.fixture.v1:${name}`);
  return { seed: Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16))) };
}
const pub = (name: string) => publicKeyOf(key(name));
const hex = (name: string, n = 64) => sha256Hex(`cusp.fixture.hex:${name}`).slice(0, n);
/** A base58-looking transaction signature for sample rows. It names no real transaction. */
const fakeSig = (name: string) => pub(`sig:${name}`) + pub(`sig2:${name}`).slice(0, 44);
const micro = (v: number) => (v / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");

const GATEWAY = key("gateway");
const ACCOUNT = pub("account:sample-buyer");

/* ---------- models (the gateway's catalogue, api/src/catalog/models.ts) ---------- */

type CatalogEntry = Omit<ApiModel, "object" | "created" | "cusp"> & {
  licence: string;
  hf_repo: string;
  manifests: ApiModel["cusp"]["manifests"];
  supports: ApiModel["cusp"]["supports"];
};

const CATALOG: CatalogEntry[] = [
  {
    id: "qwen/qwen3-8b",
    owned_by: "qwen",
    name: "Qwen3 8B",
    description: "Qwen's 8B dense model with hybrid thinking. Apache-2.0.",
    context_length: 32768,
    licence: "apache-2.0",
    hf_repo: "Qwen/Qwen3-8B",
    supports: { tools: true, json: true, reasoning: true },
    manifests: [
      { root: "1b5a3500ad508a15737ea1b60c5bf157ed4fbbcd140a328713cb07c43dbac95e", repo: "Qwen/Qwen3-8B", commit: "b968826d9c46dd6066d109eabc6255188de91218", file: null, quantization: "bf16", base: null },
      { root: "1234edc75ddd5342b8b8ad34ab2e7fb9ccf9be34e9ccf9fddf52113681a7dbd6", repo: "Qwen/Qwen3-8B-GGUF", commit: "7c41481f57cb95916b40956ab2f0b139b296d974", file: "Qwen3-8B-Q4_K_M.gguf", quantization: "int4", base: "1b5a3500ad508a15737ea1b60c5bf157ed4fbbcd140a328713cb07c43dbac95e" },
    ],
  },
  {
    id: "qwen/qwen3-4b",
    owned_by: "qwen",
    name: "Qwen3 4B",
    description: "Qwen's 4B dense model with hybrid thinking. Apache-2.0.",
    context_length: 32768,
    licence: "apache-2.0",
    hf_repo: "Qwen/Qwen3-4B",
    supports: { tools: true, json: true, reasoning: true },
    manifests: [
      { root: "7b8560a1e603745e261ff8570530afe903940bc3eef96c51961f179e385e2955", repo: "Qwen/Qwen3-4B", commit: "1cfa9a7208912126459214e8b04321603b3df60c", file: null, quantization: "bf16", base: null },
      { root: "2d4972f91e876cc47330bc22662415c8acb29fc955639f4201f84fc3f8c3e503", repo: "unsloth/Qwen3-4B-GGUF", commit: "22c9fc8a8c7700b76a1789366280a6a5a1ad1120", file: "Qwen3-4B-BF16.gguf", quantization: "bf16", base: "7b8560a1e603745e261ff8570530afe903940bc3eef96c51961f179e385e2955" },
    ],
  },
  {
    id: "openai/gpt-oss-20b",
    owned_by: "openai",
    name: "gpt-oss 20B",
    description: "Open-weight 21B mixture-of-experts reasoning model, MXFP4. Apache-2.0.",
    context_length: 131072,
    licence: "apache-2.0",
    hf_repo: "openai/gpt-oss-20b",
    supports: { tools: true, json: true, reasoning: true },
    manifests: [
      { root: "8d89d09b590b50dab0b18195a95d65774de2cbf0704f0a0729e2fd36cfe1ff9f", repo: "openai/gpt-oss-20b", commit: "6cee5e81ee83917806bbde320786a8fb61efebee", file: null, quantization: "mxfp4", base: null },
      { root: "8440b4a9771dbc1c0a101e1eb197a68a1fd76d049f35abd05c4067d11cec5425", repo: "ggml-org/gpt-oss-20b-GGUF", commit: "41e8a94d15d62070b36cf4553a0250717ecf46b8", file: "gpt-oss-20b-MXFP4.gguf", quantization: "mxfp4", base: "8d89d09b590b50dab0b18195a95d65774de2cbf0704f0a0729e2fd36cfe1ff9f" },
    ],
  },
  {
    id: "google/gemma-4-26b-a4b-it",
    owned_by: "google",
    name: "Gemma 4 26B A4B",
    description: "Google's 26B mixture-of-experts model with 4B active parameters, instruction tuned. Apache-2.0.",
    context_length: 262144,
    licence: "apache-2.0",
    hf_repo: "google/gemma-4-26b-a4b-it",
    supports: { tools: true, json: true, reasoning: false },
    manifests: [{ root: "49c12d75d429c62b6d4e072d4ad628f4b78444d39b61acb23969a6a8ec0da541", repo: "google/gemma-4-26b-a4b-it", commit: "4d7ae4984b7db7de8f8457170b3f1a419ee76d52", file: null, quantization: "bf16", base: null }],
  },
];

const model = (id: string) => CATALOG.find((m) => m.id === id)!;

/* ---------- providers ---------- */

interface ProviderDef {
  slug: string;
  name: string;
  operator: "cusp" | "independent";
  status: string;
  engine: string;
  gpu: string;
  stakeMicro: number;
  registeredDaysAgo: number;
  connected: boolean;
}

const PROVIDERS: ProviderDef[] = [
  { slug: "house-mac", name: "CUSP house node, Mac", operator: "cusp", status: "active", engine: "llama.cpp", gpu: "apple-m5-24gb", stakeMicro: 10_000_000, registeredDaysAgo: 21, connected: true },
  { slug: "house-workers", name: "CUSP reference, Workers AI", operator: "cusp", status: "active", engine: "workers-ai", gpu: "cloudflare", stakeMicro: 10_000_000, registeredDaysAgo: 21, connected: true },
  { slug: "lattice", name: "Lattice Compute (sample)", operator: "independent", status: "active", engine: "vllm", gpu: "h100-80gb", stakeMicro: 50_000_000, registeredDaysAgo: 16, connected: true },
  { slug: "northbeam", name: "Northbeam GPU (sample)", operator: "independent", status: "active", engine: "sglang", gpu: "rtx-4090-24gb", stakeMicro: 25_000_000, registeredDaysAgo: 12, connected: true },
  { slug: "halcyon", name: "Halcyon Garage (sample)", operator: "independent", status: "probation", engine: "ollama", gpu: "rtx-3090-24gb", stakeMicro: 10_000_000, registeredDaysAgo: 3, connected: true },
  { slug: "ember", name: "Ember Nodes (sample)", operator: "independent", status: "suspended", engine: "vllm", gpu: "l40s-48gb", stakeMicro: 10_000_000, registeredDaysAgo: 9, connected: false },
];

const P = (slug: string) => PROVIDERS.find((p) => p.slug === slug)!;
const authority = (slug: string) => pub(`provider:${slug}`);
const signerOf = (slug: string) => pub(`rkey:${slug}`);
const signerKey = (slug: string) => key(`rkey:${slug}`);

interface OfferDef {
  provider: string;
  model: string;
  manifest: number;
  priceIn: number;
  priceOut: number;
  tier: Tier;
  score: number;
  ttft: number;
  tps: number;
  uptime: number;
  coverage: string;
  routable?: boolean;
  reason?: string | null;
  capacity?: number;
}

const OFFERS: OfferDef[] = [
  { provider: "house-mac", model: "qwen/qwen3-8b", manifest: 1, priceIn: 40_000, priceOut: 120_000, tier: "metered", score: 9_412, ttft: 310, tps: 38, uptime: 0.996, coverage: "Every response recounted with Qwen3's tokenizer" },
  { provider: "house-mac", model: "qwen/qwen3-4b", manifest: 1, priceIn: 20_000, priceOut: 60_000, tier: "metered", score: 9_380, ttft: 240, tps: 61, uptime: 0.996, coverage: "Every response recounted with Qwen3's tokenizer" },
  { provider: "lattice", model: "qwen/qwen3-8b", manifest: 0, priceIn: 60_000, priceOut: 180_000, tier: "re-executed", score: 9_572, ttft: 180, tps: 142, uptime: 0.999, coverage: "2.1% of 18,240 requests re-scored in 7 days", capacity: 32 },
  { provider: "lattice", model: "openai/gpt-oss-20b", manifest: 0, priceIn: 50_000, priceOut: 200_000, tier: "re-executed", score: 9_488, ttft: 220, tps: 118, uptime: 0.999, coverage: "2.0% of 9,610 requests re-scored in 7 days", capacity: 32 },
  { provider: "lattice", model: "google/gemma-4-26b-a4b-it", manifest: 0, priceIn: 80_000, priceOut: 300_000, tier: "audited", score: 9_215, ttft: 260, tps: 96, uptime: 0.998, coverage: "212 canaries in 7 days, all inside the band", capacity: 16 },
  { provider: "northbeam", model: "qwen/qwen3-8b", manifest: 0, priceIn: 50_000, priceOut: 150_000, tier: "audited", score: 9_104, ttft: 240, tps: 88, uptime: 0.991, coverage: "168 canaries in 7 days, all inside the band", capacity: 8 },
  { provider: "northbeam", model: "qwen/qwen3-4b", manifest: 0, priceIn: 25_000, priceOut: 70_000, tier: "audited", score: 9_060, ttft: 190, tps: 131, uptime: 0.991, coverage: "155 canaries in 7 days, all inside the band", capacity: 8 },
  { provider: "house-workers", model: "openai/gpt-oss-20b", manifest: 0, priceIn: 60_000, priceOut: 250_000, tier: "signed", score: 8_870, ttft: 420, tps: 74, uptime: 0.999, coverage: "CUSP-operated reference; receipts signed, audits do not apply" },
  { provider: "halcyon", model: "qwen/qwen3-8b", manifest: 1, priceIn: 30_000, priceOut: 100_000, tier: "signed", score: 4_310, ttft: 520, tps: 34, uptime: 0.94, coverage: "On probation: 61 canaries so far, audit tier pending", capacity: 2 },
  { provider: "ember", model: "google/gemma-4-26b-a4b-it", manifest: 0, priceIn: 70_000, priceOut: 260_000, tier: "signed", score: 0, ttft: 300, tps: 90, uptime: 0.71, coverage: "Suspended after a deterministic fault", routable: false, reason: "receipt manifest did not match the listing" },
];

function shown(v: number): number {
  return Math.round((v * (10_000 + FEE_BPS + DEV_BPS)) / 10_000);
}

function endpointOf(o: OfferDef): ApiEndpoint {
  const p = P(o.provider);
  const m = model(o.model);
  const man = m.manifests[o.manifest]!;
  return {
    provider: authority(o.provider),
    node: signerOf(o.provider),
    name: p.name,
    operator: p.operator,
    model: o.model,
    manifest_root: man.root,
    quantization: man.quantization,
    context_length: m.context_length,
    max_output: Math.min(16384, m.context_length),
    supports: { ...m.supports },
    status: p.status,
    routable: o.routable ?? (p.connected && p.status !== "suspended"),
    reason: o.reason ?? null,
    tier: o.tier,
    score_bps: o.score,
    pricing: {
      prompt: micro(shown(o.priceIn)),
      completion: micro(shown(o.priceOut)),
      cached: micro(shown(o.priceIn)),
      provider_prompt: micro(o.priceIn),
      provider_completion: micro(o.priceOut),
      unit: "USDC per 1M tokens",
    },
    ttft_p50_ms: o.ttft,
    tps_p50: o.tps,
    capacity: o.capacity ?? 4,
    engine: p.engine,
    gpu_class: p.gpu,
    connected: p.connected,
    last_seen: p.connected ? NOW - 40_000 : NOW - 2 * DAY,
    uptime_7d: o.uptime,
    ttft_p90_ms: Math.round(o.ttft * 1.9),
    tier_coverage: o.coverage,
    tier_checked_at: NOW - 3 * HOUR,
  };
}

/** One model a provider publishes from its own machine (docs/spec.md section 10). */
const COMMUNITY = { id: "northbeam/tiny-poet-12b", provider: "northbeam", fingerprint: hex("weights:northbeam/tiny-poet-12b"), quantization: "Q4_K_M", context: 16_384, priceIn: 20_000, priceOut: 60_000, tps: 4.2, ttft: 2_900 };
const communityEndpoint: ApiEndpoint = {
  ...endpointOf(OFFERS.find((o) => o.provider === COMMUNITY.provider)!),
  model: COMMUNITY.id,
  community: true,
  manifest_root: COMMUNITY.fingerprint,
  quantization: COMMUNITY.quantization,
  context_length: COMMUNITY.context,
  max_output: 4096,
  supports: { tools: false, json: true, reasoning: false },
  tier: "signed",
  score_bps: 7_000,
  pricing: { prompt: micro(shown(COMMUNITY.priceIn)), completion: micro(shown(COMMUNITY.priceOut)), cached: micro(shown(COMMUNITY.priceIn)), provider_prompt: micro(COMMUNITY.priceIn), provider_completion: micro(COMMUNITY.priceOut), unit: "USDC per 1M tokens" },
  ttft_p50_ms: COMMUNITY.ttft,
  tps_p50: COMMUNITY.tps,
  ttft_p90_ms: Math.round(COMMUNITY.ttft * 1.9),
  capacity: 1,
  tier_coverage: null,
};

const endpoints = [...OFFERS.map(endpointOf), communityEndpoint];

const TIER_RANK: Record<Tier, number> = { signed: 1, metered: 2, audited: 3, "re-executed": 4, "upstream-attested": 3 };

const models: ApiModel[] = CATALOG.map((m) => {
  const live = endpoints.filter((e) => e.model === m.id && e.connected && e.routable);
  const min = (xs: number[]) => (xs.length ? micro(Math.min(...xs.map((x) => Math.round(x * 1e6)))) : null);
  return {
    id: m.id,
    object: "model",
    created: 0,
    owned_by: m.owned_by,
    name: m.name,
    description: m.description,
    context_length: m.context_length,
    cusp: {
      licence: m.licence,
      hf_repo: m.hf_repo,
      manifests: m.manifests,
      endpoints: live.length,
      pricing: { prompt: min(live.map((e) => Number(e.pricing!.prompt))), completion: min(live.map((e) => Number(e.pricing!.completion))), unit: "USDC per 1M tokens" },
      tiers: [...new Set(live.map((e) => e.tier))].sort((a, b) => TIER_RANK[b] - TIER_RANK[a]),
      supports: m.supports,
    },
  };
});

models.push({
  id: COMMUNITY.id,
  object: "model",
  created: 0,
  owned_by: "northbeam",
  name: "Tiny Poet 12B",
  description: "Published by northbeam from its own machine.",
  context_length: COMMUNITY.context,
  cusp: {
    licence: "not stated",
    hf_repo: null,
    manifests: [],
    endpoints: 1,
    pricing: { prompt: communityEndpoint.pricing!.prompt, completion: communityEndpoint.pricing!.completion, unit: "USDC per 1M tokens" },
    speed: { ttft_p50_ms: COMMUNITY.ttft, tps_p50: COMMUNITY.tps, label: "Slow", source: "measured" },
    tiers: ["signed"],
    supports: communityEndpoint.supports,
    community: true,
    creator: { handle: "northbeam", provider: authority("northbeam"), name: P("northbeam").name },
    fingerprint: COMMUNITY.fingerprint,
    base: null,
    architecture: "llama",
    format: "gguf",
    file: "tiny-poet-12b.Q4_K_M.gguf",
    size_bytes: 7_300_000_000,
    quantization: COMMUNITY.quantization,
    measured: { tps: COMMUNITY.tps, ttft_ms: COMMUNITY.ttft, memory_mib: 8_400, at: NOW - 3 * DAY },
    published_at: NOW - 3 * DAY,
  },
});

/* ---------- receipts ---------- */

interface Exchange {
  provider: string;
  model: string;
  prompt: string;
  answer: string;
  reasoning?: string;
  maxTokens: number;
  temperature: number;
  seed: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens?: number;
  ttft: number;
  latency: number;
  at: number;
}

function build(x: Exchange, n: number) {
  const o = OFFERS.find((f) => f.provider === x.provider && f.model === x.model)!;
  const e = endpointOf(o);
  const requestId = `01JFX${String(n).padStart(2, "0")}${hex(`rid:${n}`, 19).toUpperCase().replace(/[^0-9A-HJKMNP-TV-Z]/g, "Q")}`.slice(0, 26);
  const hashed: HashedRequest = {
    model: x.model,
    messages: [{ role: "user", content: x.prompt }],
    tools: null,
    tool_choice: null,
    response_format: null,
    max_tokens: x.maxTokens,
    temperature: x.temperature,
    top_p: null,
    top_k: null,
    seed: x.seed,
    stop: null,
  };
  const assembled = { content: x.answer, reasoning: x.reasoning ?? null, tool_calls: null, finish_reason: "stop" };
  const p = P(x.provider);
  const receipt: ReceiptV1 = {
    v: 1,
    requestId,
    provider: e.provider,
    signer: e.node,
    model: x.model,
    manifestRoot: e.manifest_root,
    quantization: e.quantization,
    kvCacheDtype: p.engine === "vllm" ? "bf16" : null,
    engine: p.engine,
    engineVersion: p.engine === "llama.cpp" ? "b6981" : p.engine === "vllm" ? "0.12.1" : p.engine === "sglang" ? "0.5.4" : p.engine === "ollama" ? "0.13.0" : null,
    gpuClass: p.gpu,
    servedVia: "self",
    upstream: null,
    sampling: { temperature: x.temperature, top_p: null, top_k: null, max_tokens: x.maxTokens, seed: x.seed },
    requestHash: requestHashV1(hashed),
    responseHash: responseHashV1(assembled),
    promptTokens: x.promptTokens,
    completionTokens: x.completionTokens,
    cachedTokens: 0,
    reasoningTokens: x.reasoningTokens ?? 0,
    finishReason: "stop",
    ttftMs: x.ttft,
    latencyMs: x.latency,
    servedAt: x.at,
    offerVersion: 1,
    nonce: hex(`nonce:${n}`, 32),
  };
  const signed: SignedReceiptV1 = signReceiptV1(signerKey(x.provider), receipt);
  const costMicro = Math.round((x.promptTokens * shown(o.priceIn) + x.completionTokens * shown(o.priceOut)) / 1e6);
  const cs = countersign(GATEWAY, { requestId, receiptHash: receiptV1Hash(receipt), billedMicro: String(costMicro), payer: ACCOUNT, channel: null, cumulativeMicro: null });
  const meta: CuspMeta = { requestId, provider: e.provider, model: x.model, manifestRoot: e.manifest_root, tier: o.tier, costMicro: String(costMicro), receipt: signed, countersignature: cs };
  return { hashed, assembled, meta, endpoint: e, costMicro };
}

/** Split an answer into stream chunks the way an engine sends them, ending with the usage chunk and [DONE]. */
function sse(id: string, modelId: string, x: Exchange, meta: CuspMeta): string[] {
  const created = Math.floor(x.at / 1000);
  const base = { id, object: "chat.completion.chunk", created, model: modelId };
  const out: string[] = [JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })];
  if (x.reasoning) for (const piece of x.reasoning.match(/\S+\s*/g) ?? []) out.push(JSON.stringify({ ...base, choices: [{ index: 0, delta: { reasoning_content: piece }, finish_reason: null }] }));
  for (const piece of x.answer.match(/\S+\s*/g) ?? []) out.push(JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] }));
  out.push(JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }));
  out.push(
    JSON.stringify({
      ...base,
      choices: [],
      usage: { prompt_tokens: x.promptTokens, completion_tokens: x.completionTokens, total_tokens: x.promptTokens + x.completionTokens, completion_tokens_details: { reasoning_tokens: x.reasoningTokens ?? 0 } },
      cusp: meta,
    }),
  );
  out.push("[DONE]");
  return out;
}

const PLAY_PROMPT = "In two sentences: what does a signed receipt from an inference provider prove, and what does it not?";

const EXCHANGES: Exchange[] = [
  {
    provider: "lattice",
    model: "qwen/qwen3-8b",
    prompt: PLAY_PROMPT,
    answer:
      "A signed receipt proves the provider committed, under its registered key, to a specific model build, this exact request and this exact answer, so it cannot later deny what it claimed. It does not prove that model actually ran; that needs separate checks such as audits or re-execution.",
    maxTokens: 256,
    temperature: 0,
    seed: 1_844_674_407,
    promptTokens: 31,
    completionTokens: 58,
    ttft: 176,
    latency: 590,
    at: NOW - 6 * 60_000,
  },
  {
    provider: "house-mac",
    model: "qwen/qwen3-4b",
    prompt: PLAY_PROMPT,
    answer:
      "It proves the provider signed a claim naming the model, its weights manifest, your request and the response, and is accountable for that claim. It does not show the named weights produced the answer.",
    maxTokens: 256,
    temperature: 0,
    seed: 2_731_009_117,
    promptTokens: 31,
    completionTokens: 41,
    ttft: 233,
    latency: 910,
    at: NOW - 14 * 60_000,
  },
  {
    provider: "lattice",
    model: "openai/gpt-oss-20b",
    prompt: PLAY_PROMPT,
    reasoning: "The user wants a two-sentence answer. Cover what signing binds and the gap it leaves.",
    answer:
      "A signed receipt binds the provider to a claim: this model build, this request, this response and these token counts, under a key registered on chain. It does not prove the weights it names were the ones that ran; only audits, re-execution or attested hardware speak to that.",
    maxTokens: 512,
    temperature: 0.2,
    seed: 991_204_558,
    promptTokens: 88,
    completionTokens: 79,
    reasoningTokens: 18,
    ttft: 214,
    latency: 1_020,
    at: NOW - 41 * 60_000,
  },
  {
    provider: "lattice",
    model: "google/gemma-4-26b-a4b-it",
    prompt: PLAY_PROMPT,
    answer:
      "It proves the provider put its registered key behind a statement of which model build answered, what you asked and what came back. It does not prove the statement is true about the weights; audits and canaries estimate that over time.",
    maxTokens: 256,
    temperature: 0,
    seed: 4_022_118_903,
    promptTokens: 34,
    completionTokens: 49,
    ttft: 262,
    latency: 790,
    at: NOW - 3 * HOUR,
  },
  {
    provider: "northbeam",
    model: "qwen/qwen3-8b",
    prompt: "Write a haiku about payment channels.",
    answer: "Vouchers stack like snow,\none signature at the end:\nthe channel settles.",
    maxTokens: 64,
    temperature: 0.7,
    seed: 77_301_229,
    promptTokens: 16,
    completionTokens: 21,
    ttft: 238,
    latency: 480,
    at: NOW - 5 * HOUR,
  },
  {
    provider: "house-workers",
    model: "openai/gpt-oss-20b",
    prompt: "Give me three names for a sourdough starter.",
    answer: "Clint Yeastwood, Bread Pitt and Doughlores.",
    maxTokens: 64,
    temperature: 0.9,
    seed: 600_211_874,
    promptTokens: 19,
    completionTokens: 14,
    ttft: 410,
    latency: 690,
    at: NOW - 9 * HOUR,
  },
  {
    provider: "halcyon",
    model: "qwen/qwen3-8b",
    prompt: "Translate 'open market' into French.",
    answer: "Marché ouvert.",
    maxTokens: 32,
    temperature: 0,
    seed: 3_303_118_044,
    promptTokens: 18,
    completionTokens: 6,
    ttft: 505,
    latency: 640,
    at: NOW - 26 * HOUR,
  },
];

const built = EXCHANGES.map((x, i) => ({ x, ...build(x, i + 1) }));

/* Hourly receipts anchors: every receipt older than one hour is in the root of its hour (with other traffic). */
const anchors: Record<string, AnchorProof> = {};
const byHour = new Map<number, typeof built>();
for (const b of built) {
  if (NOW - b.x.at < HOUR) continue;
  const epoch = Math.floor(b.x.at / HOUR);
  byHour.set(epoch, [...(byHour.get(epoch) ?? []), b]);
}
for (const [epoch, bs] of byHour) {
  const others = Array.from({ length: 37 }, (_, i) => receiptLeaf(hex(`other:${epoch}:${i}`)));
  const leaves = [...bs.map((b) => receiptLeaf(receiptV1Hash(b.meta.receipt.receipt))), ...others];
  const root = merkleRoot(leaves);
  for (const b of bs) {
    const leaf = receiptLeaf(receiptV1Hash(b.meta.receipt.receipt));
    anchors[b.meta.requestId] = { kind: "receipts", epoch, root, leaf, proof: merkleProof(leaves, leaf), signature: null, posted_at: (epoch + 1) * HOUR + 4 * 60_000 };
  }
}

const generations: Record<string, ApiGeneration> = {};
const usage: ApiUsageRow[] = [];
for (const b of built) {
  const id = b.meta.requestId;
  generations[id] = {
    id,
    model: b.x.model,
    provider: b.meta.provider,
    status: "ok",
    tier: b.meta.tier,
    cost_micro: b.meta.costMicro,
    usage: { prompt_tokens: b.x.promptTokens, completion_tokens: b.x.completionTokens, cached_tokens: 0 },
    ttft_ms: b.x.ttft,
    latency_ms: b.x.latency,
    receipt: b.meta.receipt,
    countersignature: b.meta.countersignature,
    anchor: anchors[id] ?? null,
    audit: b.meta.tier === "metered" || b.meta.tier === "re-executed" ? { kind: "recount", ok: true, detail: `Recounted with the model's pinned tokenizer: ${b.x.completionTokens} completion tokens, no difference.`, at: b.x.at + 20 * 60_000 } : null,
    created_at: b.x.at,
  };
  usage.push({
    id,
    provider: b.meta.provider,
    model: b.x.model,
    status: "ok",
    billed_micro: b.meta.costMicro,
    prompt_tokens: b.x.promptTokens,
    completion_tokens: b.x.completionTokens,
    cached_tokens: 0,
    ttft_ms: b.x.ttft,
    latency_ms: b.x.latency,
    tier: b.meta.tier,
    receipt_hash: receiptV1Hash(b.meta.receipt.receipt),
    error: null,
    created_at: b.x.at,
  });
}
// One failed request: no provider answered in time, nothing billed.
usage.push({ id: "01JFX09NOPROVIDERANSWERQQQ", provider: null, model: "google/gemma-4-26b-a4b-it", status: "error", billed_micro: "0", prompt_tokens: null, completion_tokens: null, cached_tokens: null, ttft_ms: null, latency_ms: null, tier: null, receipt_hash: null, error: "no provider answered", created_at: NOW - 30 * HOUR });
usage.sort((a, b) => b.created_at - a.created_at);

/** The playground's recorded exchanges: one per model, replayed through the same stream assembler. */
const playground = built
  .filter((b) => b.x.prompt === PLAY_PROMPT)
  .map((b) => ({ model: b.x.model, request: b.hashed, chunks: sse(`chatcmpl-${b.meta.requestId}`, b.x.model, b.x, b.meta), ttft_ms: b.x.ttft, latency_ms: b.x.latency }));

/* ---------- providers ---------- */

function scoreHistory(slug: string): ScorePoint[] {
  const out: ScorePoint[] = [];
  for (const o of OFFERS.filter((f) => f.provider === slug)) {
    const days = Math.min(14, P(slug).registeredDaysAgo);
    for (let a = days - 1; a >= 0; a--) {
      const day = new Date(NOW - a * DAY).toISOString().slice(0, 10);
      const wobble = Math.round(Math.sin((a + o.score) / 2) * 60);
      const ramp = slug === "halcyon" ? Math.round((1 - a / days) * 600) - 600 : 0;
      const fault = slug === "ember" && a <= 2 ? -o.score : 0;
      const s = Math.max(0, Math.min(10_000, o.score + wobble + ramp + fault - (slug === "ember" && a > 2 ? -8_000 : 0)));
      out.push({ day, model: o.model, score_bps: s, r_bps: Math.min(10_000, s + 300), v_bps: Math.min(10_000, s + 200), l_bps: 9_000, t_bps: 8_800, n: 400 + (13 - a) * 90 });
    }
  }
  return out;
}

const INCIDENTS: Record<string, Incident[]> = {
  ember: [
    {
      id: "inc-ember-1",
      at: NOW - 2 * DAY - 5 * HOUR,
      kind: "deterministic-fault",
      title: "Receipt named a manifest outside the listing",
      detail: "Three receipts named manifest 0x5e71… while the endpoint lists Gemma 4 26B A4B bf16. The requests were not billed and the endpoint was suspended pending review.",
      resolved_at: null,
      evidence: hex("evidence:ember"),
    },
  ],
  halcyon: [
    {
      id: "inc-halcyon-1",
      at: NOW - 1 * DAY - 2 * HOUR,
      kind: "outage",
      title: "Node offline for 52 minutes",
      detail: "The node's connection dropped and in-flight requests failed over to other providers. No requests were billed to it.",
      resolved_at: NOW - 1 * DAY - 70 * 60_000,
      evidence: null,
    },
  ],
};

const providers: ApiProviderSummary[] = PROVIDERS.map((p) => {
  const eps = endpoints.filter((e) => e.provider === authority(p.slug));
  return { provider: authority(p.slug), name: p.name, operator: p.operator, status: p.status, nodes: 1, models: [...new Set(eps.map((e) => e.model))], connected: p.connected, score_bps: Math.max(...eps.map((e) => e.score_bps)) };
});

const providerDetails: Record<string, ApiProviderDetail> = {};
for (const p of PROVIDERS) {
  const a = authority(p.slug);
  const eps = endpoints.filter((e) => e.provider === a);
  const reqs = p.slug === "lattice" ? 4_120 : p.slug === "northbeam" ? 1_180 : p.slug === "halcyon" ? 140 : p.slug === "ember" ? 0 : 2_010;
  providerDetails[a] = {
    provider: a,
    name: p.name,
    operator: p.operator,
    status: p.status,
    endpoints: eps,
    last_24h: { requests: reqs, ok: Math.round(reqs * 0.996), earned_micro: Math.round(reqs * 140), completion_tokens: reqs * 310 },
    stake_micro: String(p.stakeMicro),
    score_history: scoreHistory(p.slug),
    incidents: INCIDENTS[p.slug] ?? [],
    registered_at: NOW - p.registeredDaysAgo * DAY,
  };
}

/* ---------- account ---------- */

const spent = usage.reduce((s, u) => s + Number(u.billed_micro), 0);
const account: ApiAccount = {
  account: ACCOUNT,
  balance: { account: ACCOUNT, creditsMicro: String(2_000_000 - spent), heldMicro: "0", spentMicro: String(spent), starterGranted: true, channel: null },
  mode: "credits",
  cluster: "devnet",
  limits: { daily_spend_micro: "5000000", rpm: 60 },
};

const keys: ApiKeyRow[] = [
  { prefix: "cusp_sk_7Yh2Qm", name: "laptop", created_at: NOW - 2 * DAY, revoked_at: null, last_used_at: NOW - 6 * 60_000 },
  { prefix: "cusp_sk_Hc91Ld", name: "ci", created_at: NOW - 5 * DAY, revoked_at: NOW - 1 * DAY, last_used_at: NOW - 1 * DAY - HOUR },
];

/* ---------- network, status ---------- */

const networkStats: ApiNetworkStats = {
  last_24h: { requests: 9_450, ok: 9_412, prompt_tokens: 3_120_400, completion_tokens: 2_870_100, billed_micro: 1_318_220, accounts: 214 },
  live: { providers: 5, nodes: 5, endpoints: endpoints.filter((e) => e.connected).length },
  house_providers: 2,
};

const status: ApiStatus = {
  status: "operational",
  components: { api: "ok", directory: "ok", payments: "credits only (devnet)", anchoring: "hourly receipts roots" },
  models: CATALOG.map((m) => ({ model: m.id, endpoints: endpoints.filter((e) => e.model === m.id && e.connected && e.routable).length })),
  last_hour: { n: 402, ok: 400, ttft_ms: 236 },
  checked_in_ms: 14,
  incidents: [...INCIDENTS.ember!, ...INCIDENTS.halcyon!],
  last_anchor_at: NOW - 56 * 60_000,
  settler_lag_s: 240,
};

const networkLedger: ApiNetworkLedger = {
  anchors: [
    ...Array.from({ length: 6 }, (_, i) => {
      const epoch = Math.floor(NOW / HOUR) - 1 - i;
      return { kind: "receipts" as const, epoch, root: anchors[Object.keys(anchors).find((k) => anchors[k]!.epoch === epoch) ?? ""]?.root ?? hex(`root:r:${epoch}`), count: 380 + ((i * 37) % 90), posted_at: (epoch + 1) * HOUR + 4 * 60_000, signature: fakeSig(`anchor:r:${epoch}`) };
    }),
    { kind: "usage", epoch: 20_444, root: hex("root:u:1"), count: 4, posted_at: NOW - 11 * HOUR, signature: fakeSig("anchor:u:1") },
    { kind: "score", epoch: 20_444, root: hex("root:s:1"), count: 10, posted_at: NOW - 11 * HOUR + 120_000, signature: fakeSig("anchor:s:1") },
  ],
  settlements: [
    { signature: fakeSig("settle:1"), at: NOW - 22 * 60_000, leg: 2, channels: 3, amount_micro: "184320" },
    { signature: fakeSig("settle:2"), at: NOW - 38 * 60_000, leg: 1, channels: 4, amount_micro: "402118" },
    { signature: fakeSig("settle:3"), at: NOW - 53 * 60_000, leg: 1, channels: 4, amount_micro: "377904" },
    { signature: fakeSig("settle:4"), at: NOW - 2 * HOUR, leg: 2, channels: 2, amount_micro: "96550" },
  ],
  open_channels: { leg1: 37, leg2: 4 },
  totals: { settled_micro: "48210330", dev_vaults_micro: "471020", fees_micro: "942040" },
};

/* ---------- provider console, developer console ---------- */

export const SAMPLE_PROVIDER = authority("northbeam");

const NB_NODE = signerOf("northbeam");
const manifestOf = (model: string) => CATALOG.find((m) => m.id === model)!.manifests[0]!.root;
const passing = (model: string, name: string, tps: number) => [
  { name: "health", ok: true, detail: "Connected and answered a ping in 80 ms." },
  { name: "offer", ok: true, detail: `Serves ${model} with manifest ${manifestOf(model).slice(0, 6)}…${manifestOf(model).slice(-4)}, as offered on chain.` },
  { name: "receipt-stream", ok: true, detail: "Streamed answer carried a valid receipt and engine usage." },
  { name: "receipt-json", ok: true, detail: "Non-streamed answer carried a valid receipt." },
  { name: "canary-band", ok: true, detail: `40 temperature-0 canaries inside ${name}'s reference band.` },
  { name: "token-parity", ok: true, detail: "Usage matched the pinned tokenizer on 40 of 40 replies." },
  { name: "tool-calls", ok: true, detail: "6 of 6 tool-call probes returned valid JSON arguments." },
  { name: "throughput", ok: true, detail: `${tps} tok/s p50 at the declared capacity of 8.` },
];

const admission: ApiAdmission[] = [
  { kind: "admission", id: "adm-nb-qwen3-8b", at: NOW - 12 * DAY + 2 * HOUR, provider: SAMPLE_PROVIDER, signer: NB_NODE, model: "qwen/qwen3-8b", manifestRoot: manifestOf("qwen/qwen3-8b"), passed: true, checks: passing("qwen/qwen3-8b", "Qwen3 8B", 88) },
  { kind: "admission", id: "adm-nb-qwen3-4b", at: NOW - 12 * DAY + 3 * HOUR, provider: SAMPLE_PROVIDER, signer: NB_NODE, model: "qwen/qwen3-4b", manifestRoot: manifestOf("qwen/qwen3-4b"), passed: true, checks: passing("qwen/qwen3-4b", "Qwen3 4B", 131) },
  {
    kind: "admission",
    id: "adm-nb-gpt-oss-20b",
    at: NOW - 3 * HOUR,
    provider: SAMPLE_PROVIDER,
    signer: NB_NODE,
    model: "openai/gpt-oss-20b",
    manifestRoot: manifestOf("openai/gpt-oss-20b"),
    passed: false,
    checks: [
      { name: "health", ok: true, detail: "Connected and answered a ping in 85 ms." },
      { name: "offer", ok: true, detail: "Serves openai/gpt-oss-20b with the pinned MXFP4 manifest, as offered on chain." },
      { name: "receipt-stream", ok: true, detail: "Streamed answer carried a valid receipt and engine usage." },
      { name: "receipt-json", ok: true, detail: "Non-streamed answer carried a valid receipt." },
      { name: "canary-band", ok: true, detail: "40 temperature-0 canaries inside gpt-oss 20B's reference band." },
      { name: "token-parity", ok: true, detail: "Usage matched the pinned tokenizer on 40 of 40 replies." },
      { name: "tool-calls", ok: true, detail: "Tools are not offered for this endpoint; skipped." },
      { name: "throughput", ok: false, detail: "19 tok/s p50 at the declared capacity of 8, under the 25 tok/s floor; 3 of 40 requests timed out.", fix: "Lower --capacity to what the GPU sustains (cusp-node init --capacity 4 --force), or move this model to a larger GPU, then restart the node. Admission runs again on reconnect." },
    ],
  },
];

const hourly = [31, 22, 18, 12, 9, 11, 20, 38, 55, 61, 66, 70, 64, 58, 52, 57, 49, 41, 47, 53, 44, 39, 36, 34];
const nbPrice = (n: number) => Math.round(n * 1180 * 0.1); // about 118 micro-USDC per request at Northbeam's prices
const activity: ApiProviderActivity = {
  provider: SAMPLE_PROVIDER,
  nodes: [
    { node: NB_NODE, version: "0.4.1", connected: true, last_seen: NOW - 9_000, engine: "sglang 0.4.6", gpu_class: "rtx-4090-24gb", models: ["qwen/qwen3-8b", "qwen/qwen3-4b", "openai/gpt-oss-20b"], in_flight: 3, capacity: 8, phase: "serving" },
  ],
  hours: hourly.map((n, i) => {
    const errors = i === 20 ? 3 : i === 7 ? 1 : 0;
    return { hour: NOW - (23 - i) * HOUR, requests: n, ok: n - errors, errors, earned_micro: String(nbPrice(n - errors)) };
  }),
  errors: [
    { at: NOW - 3 * HOUR - 20 * 60_000, node: NB_NODE, model: "openai/gpt-oss-20b", code: "timeout", message: "No first token within 30 s; the request went to the next provider and was not billed.", request_id: "01JFWZ8Q3V2B7M4N6P8R0T2X4Z" },
    { at: NOW - 3 * HOUR - 24 * 60_000, node: NB_NODE, model: "openai/gpt-oss-20b", code: "timeout", message: "No first token within 30 s; the request went to the next provider and was not billed.", request_id: "01JFWZ5D9G1H3K5M7P9R1T3V5X" },
    { at: NOW - 3 * HOUR - 31 * 60_000, node: NB_NODE, model: "openai/gpt-oss-20b", code: "timeout", message: "No first token within 30 s; the request went to the next provider and was not billed.", request_id: null },
    { at: NOW - 16 * HOUR, node: NB_NODE, model: "qwen/qwen3-8b", code: "receipt_fault", message: "Receipt response hash did not match the streamed answer; the request was not billed and its share was withheld.", request_id: "01JFVY2C4E6G8J0L2N4Q6S8U0W" },
  ],
  earnings: {
    today_micro: "118400",
    week_micro: "796210",
    unsettled_micro: "41380",
    withheld_micro: "236",
    days: Array.from({ length: 7 }, (_, i) => ({ day: new Date(NOW - (6 - i) * DAY).toISOString().slice(0, 10), requests: [910, 1040, 980, 1210, 1130, 1180, 760][i]!, earned_micro: String([96120, 110400, 104800, 128300, 120090, 118100, 118400][i]) })),
    vouchers: [{ channel: pub("leg2:northbeam"), cumulativeMicro: "796210", settledMicro: "754830", issued_at: NOW - 90_000 }],
  },
};

const devVaults: DevVault[] = CATALOG.map((m, i) => ({
  model: m.id,
  manifest_root: m.manifests[0]!.root,
  hf_repo: m.hf_repo,
  claim: "unclaimed",
  payout: null,
  royalty_bps: 0,
  accrued_micro: String([182_400, 61_020, 154_330, 73_270][i]),
  withdrawn_micro: "0",
  challenge_until: null,
  independent_buyers: [131, 48, 97, 52][i]!,
}));

/* ---------- write ---------- */

const files: Record<string, unknown> = {
  "models.json": models,
  "endpoints.json": endpoints,
  "providers.json": providers,
  "provider-details.json": providerDetails,
  "generations.json": generations,
  "usage.json": usage,
  "account.json": account,
  "keys.json": keys,
  "network-stats.json": networkStats,
  "status.json": status,
  "network-ledger.json": networkLedger,
  "admission.json": admission,
  "activity.json": activity,
  "dev-vaults.json": devVaults,
  "playground.json": playground,
  "meta.json": { generated_for: new Date(NOW).toISOString(), sample_provider: SAMPLE_PROVIDER, gateway_key: publicKeyOf(GATEWAY), fee_bps: FEE_BPS, dev_share_bps: DEV_BPS, note: "Sample data for the CUSP app. Providers, prices and traffic are invented; receipts are signed with fixed sample keys." },
};

for (const [name, value] of Object.entries(files)) writeFileSync(`${OUT}${name}`, `${JSON.stringify(value, null, 2)}\n`);
console.log(`wrote ${Object.keys(files).length} files to ${OUT} (canonical check: ${canonicalJson({ b: 1, a: 2 })})`);
