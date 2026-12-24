/**
 * Sample data, shaped exactly like the gateway's responses. Regenerate with
 * `node --import ./scripts/test/ts-resolve.mjs lib/cusp/fixtures/generate.mts`. The UI labels anything read from
 * here as sample data.
 */
import type {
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
  DevVault,
} from "../api-types";
import accountJson from "./account.json" with { type: "json" };
import admissionJson from "./admission.json" with { type: "json" };
import devVaultsJson from "./dev-vaults.json" with { type: "json" };
import activityJson from "./activity.json" with { type: "json" };
import endpointsJson from "./endpoints.json" with { type: "json" };
import generationsJson from "./generations.json" with { type: "json" };
import keysJson from "./keys.json" with { type: "json" };
import metaJson from "./meta.json" with { type: "json" };
import modelsJson from "./models.json" with { type: "json" };
import networkLedgerJson from "./network-ledger.json" with { type: "json" };
import networkStatsJson from "./network-stats.json" with { type: "json" };
import playgroundJson from "./playground.json" with { type: "json" };
import providerDetailsJson from "./provider-details.json" with { type: "json" };
import providersJson from "./providers.json" with { type: "json" };
import statusJson from "./status.json" with { type: "json" };
import usageJson from "./usage.json" with { type: "json" };

export interface RecordedExchange {
  model: string;
  request: { model: string; messages: { role: string; content: string }[]; max_tokens: number | null; temperature: number | null; seed: number | null; [k: string]: unknown };
  /** SSE `data:` payloads in order, ending with the usage chunk (carrying `cusp`) and `[DONE]`. */
  chunks: string[];
  ttft_ms: number;
  latency_ms: number;
}

export const models = modelsJson as unknown as ApiModel[];
export const endpoints = endpointsJson as unknown as ApiEndpoint[];
export const providers = providersJson as unknown as ApiProviderSummary[];
export const providerDetails = providerDetailsJson as unknown as Record<string, ApiProviderDetail>;
export const generations = generationsJson as unknown as Record<string, ApiGeneration>;
export const usage = usageJson as unknown as ApiUsageRow[];
export const account = accountJson as unknown as ApiAccount;
export const keys = keysJson as unknown as ApiKeyRow[];
export const networkStats = networkStatsJson as unknown as ApiNetworkStats;
export const status = statusJson as unknown as ApiStatus;
export const networkLedger = networkLedgerJson as unknown as ApiNetworkLedger;
export const admission = admissionJson as unknown as ApiAdmission[];
export const activity = activityJson as unknown as ApiProviderActivity;
export const devVaults = devVaultsJson as unknown as DevVault[];
export const playground = playgroundJson as unknown as RecordedExchange[];
export const meta = metaJson as { generated_for: string; sample_provider: string; gateway_key: string; fee_bps: number; dev_share_bps: number; note: string };
export const SAMPLE_PROVIDER = meta.sample_provider;
