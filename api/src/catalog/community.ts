/**
 * Community models (docs/spec.md section 10, "Community models"): models outside the catalogue, published by the provider that serves them.
 *
 * The provider's wallet publishes one by signing two things on chain: its node's receipt key, and an offer for the
 * model's fingerprint (the sha256 of its weights file, in the manifest root's place). The node then describes the model
 * in its hello. So a row is written only for a node whose receipt key is registered, and a model is listed only while
 * its provider has an offer for that fingerprint. Buyers ask for it by its full id: `cusp/auto` and model fallback
 * never pick one.
 */
import { communityIdProblem, MAX_COMMUNITY_ID, speedLabel } from "@cusp/sdk/community";
import type { NodeModel } from "@cusp/sdk/node-protocol";

import { offerFor, type ChainOffer } from "../chain/registry";
import { CATALOG, isCatalogueRoot, type CatalogModel } from "./models";

/** Models one provider may publish. */
export const MAX_PER_PROVIDER = 32;
/** A model whose node has been away this long is no longer listed. */
export const LISTED_FOR_MS = 7 * 86_400_000;

export interface CommunityRow {
  id: string;
  handle: string;
  provider: string;
  fingerprint: string;
  name: string;
  base: string | null;
  architecture: string | null;
  format: string;
  file: string | null;
  size_bytes: number | null;
  quantization: string;
  context_length: number;
  max_output: number;
  supports: string;
  measured_tps: number | null;
  measured_ttft_ms: number | null;
  measured_mem_mib: number | null;
  measured_at: number | null;
  created_at: number;
  updated_at: number;
}

/** Why a node's community model cannot be published under this name, or null. Ownership of the handle is `claim`'s to check. */
export function publishProblem(m: Pick<NodeModel, "id" | "manifestRoot">): string | null {
  const bad = communityIdProblem(m.id);
  if (bad) return bad;
  const handle = m.id.split("/")[0]!;
  if (CATALOG.some((c) => c.author === handle || c.id.startsWith(`${handle}/`))) return `the handle ${handle} is reserved; choose your own`;
  if (isCatalogueRoot(m.manifestRoot)) return "this fingerprint is a catalogue build's";
  return null;
}

const taken = (handle: string) => `the handle ${handle} belongs to another provider; publish under another one`;

/** Whether `provider` (or anyone, when null) may still publish under this id. */
export async function nameProblem(db: D1Database, id: string, provider: string | null): Promise<string | null> {
  const bad = publishProblem({ id, manifestRoot: "" });
  if (bad) return bad;
  const handle = id.split("/")[0]!;
  const owner = await db.prepare("SELECT provider FROM community_models WHERE handle = ? LIMIT 1").bind(handle).first<{ provider: string }>();
  return owner && owner.provider !== provider ? taken(handle) : null;
}

/**
 * Record a model of a registered provider: the first provider to publish under a handle keeps it. Publishing the same
 * file under another name renames it. Returns why it was refused, or null.
 */
export async function claim(db: D1Database, provider: string, m: NodeModel, now = Date.now()): Promise<string | null> {
  const c = m.community;
  if (!c) return "model not in the catalogue";
  const bad = publishProblem(m);
  if (bad) return bad;
  const handle = m.id.split("/")[0]!;
  // The handle's owner and the limit are checked inside the insert, so two providers at once cannot both get a handle.
  const [, put] = await db.batch([
    db.prepare("DELETE FROM community_models WHERE provider = ?1 AND fingerprint = ?2 AND id != ?3 AND NOT EXISTS (SELECT 1 FROM community_models WHERE handle = ?4 AND provider != ?1)").bind(provider, m.manifestRoot, m.id, handle),
    db
      .prepare(
        `INSERT INTO community_models (id, handle, provider, fingerprint, name, base, architecture, format, file, size_bytes, quantization, context_length, max_output, supports, measured_tps, measured_ttft_ms, measured_mem_mib, measured_at, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?19
          WHERE NOT EXISTS (SELECT 1 FROM community_models WHERE handle = ?2 AND provider != ?3)
            AND (SELECT COUNT(*) FROM community_models WHERE provider = ?3 AND id != ?1) < ?20
         ON CONFLICT (id) DO UPDATE SET fingerprint = ?4, name = ?5, base = ?6, architecture = ?7, format = ?8, file = ?9, size_bytes = ?10, quantization = ?11, context_length = ?12, max_output = ?13, supports = ?14,
           measured_tps = ?15, measured_ttft_ms = ?16, measured_mem_mib = ?17, measured_at = ?18, updated_at = ?19`,
      )
      .bind(m.id, handle, provider, m.manifestRoot, c.name, c.base, c.architecture, c.format, c.file, c.sizeBytes, m.quantization, m.contextLength, m.maxOutput, JSON.stringify(m.supports), c.measured?.tps ?? null, c.measured?.ttftMs ?? null, c.measured?.memMiB ?? null, c.measured?.at ?? null, now, MAX_PER_PROVIDER),
  ]);
  if (put!.meta.changes) return null;
  return (await nameProblem(db, m.id, provider)) ?? `a provider can publish at most ${MAX_PER_PROVIDER} models`;
}

/** The community models a request names, by id. Catalogue ids never reach the database. */
export async function namedCommunity(db: D1Database, ids: unknown[], known: (id: string) => boolean, max = 10): Promise<Map<string, CatalogModel>> {
  const ask = [...new Set(ids.filter((x): x is string => typeof x === "string" && x.length <= MAX_COMMUNITY_ID + 8).map((x) => x.trim().toLowerCase()))].filter((id) => !known(id) && communityIdProblem(id) === null).slice(0, max);
  if (!ask.length) return new Map();
  const { results } = await db.prepare(`SELECT * FROM community_models WHERE id IN (${ask.map(() => "?").join(", ")})`).bind(...ask).all<CommunityRow>();
  return new Map(results.map((r) => [r.id, communityModel(r)]));
}

function supportsOf(r: Pick<CommunityRow, "supports">): CatalogModel["supports"] {
  try {
    const s = JSON.parse(r.supports) as Partial<CatalogModel["supports"]>;
    return { tools: s.tools === true, json: s.json === true, reasoning: s.reasoning === true };
  } catch {
    return { tools: false, json: false, reasoning: false };
  }
}

/** Tokens a request without `max_tokens` may produce: less than the catalogue's, because these models are often slow. */
const DEFAULT_MAX_TOKENS = 1024;

/** A community model in the shape routing works with. */
export function communityModel(r: CommunityRow): CatalogModel {
  return {
    id: r.id,
    name: r.name,
    author: r.handle,
    description: `${r.name}, published by ${r.handle} and served from their own machine.`,
    licence: "not stated",
    hfRepo: "",
    family: r.id,
    paramsB: 1,
    contextLength: r.context_length,
    maxOutput: r.max_output,
    supports: supportsOf(r),
    manifests: [],
    defaultMaxTokens: Math.min(DEFAULT_MAX_TOKENS, r.max_output, Math.max(1, Math.floor(r.context_length / 2))),
    community: { tps: r.measured_tps, ttftMs: r.measured_ttft_ms },
  };
}

export type ListedCommunity = CommunityRow & { provider_name: string };

/** Community models buyers can see: their provider is in good standing, prices them on chain, and was here this week. */
export async function listCommunity(db: D1Database, now = Date.now()): Promise<ListedCommunity[]> {
  const { results } = await db
    .prepare(
      `SELECT c.*, p.name AS provider_name, p.offers AS offers,
              MAX(c.updated_at, COALESCE((SELECT MAX(last_seen) FROM endpoints e WHERE e.provider = c.provider AND e.model = c.id AND e.community = 1), 0)) AS seen_at
         FROM community_models c JOIN chain_providers p ON p.provider = c.provider
        WHERE p.status NOT IN ('suspended', 'exiting') ORDER BY c.created_at DESC LIMIT 500`,
    )
    .all<ListedCommunity & { offers: string; seen_at: number }>();
  return results.filter((r) => r.seen_at > now - LISTED_FOR_MS && offerFor(JSON.parse(r.offers) as Record<string, ChainOffer>, r.id, r.fingerprint));
}

/** The `cusp` fields only a community model has in `GET /v1/models`. `live`: medians over recent requests. */
export function communityView(r: ListedCommunity, live: { tps: number | null; ttftMs: number | null } | null) {
  const tps = live?.tps ?? r.measured_tps;
  return {
    community: true,
    creator: { handle: r.handle, provider: r.provider, name: r.provider_name },
    /** sha256 of the weights file; receipts carry it as their manifest root. */
    fingerprint: r.fingerprint,
    base: r.base,
    architecture: r.architecture,
    format: r.format,
    file: r.file,
    size_bytes: r.size_bytes,
    quantization: r.quantization,
    speed: tps === null ? null : { ttft_p50_ms: live?.tps != null ? live.ttftMs : r.measured_ttft_ms, tps_p50: Math.round(tps * 10) / 10, label: speedLabel(tps), source: live?.tps != null ? ("live" as const) : ("measured" as const) },
    measured: r.measured_at === null ? null : { tps: r.measured_tps, ttft_ms: r.measured_ttft_ms, memory_mib: r.measured_mem_mib, at: r.measured_at },
    published_at: r.created_at,
  };
}

/** What a request to a catalogue model may take in all. */
export const DEADLINE_MS = 300_000;
/** A credit or channel hold is given back after 15 minutes (channel-session.ts), so no request may run longer. */
const MAX_DEADLINE_MS = 14 * 60_000;

/** A slow community model gets the time its own speed needs: twice the expected answer, plus loading the model. */
export function deadlineMs(m: Pick<CatalogModel, "community">, e: { tpsP50: number | null; ttftP50Ms: number | null }, maxTokens: number): number {
  if (!m.community) return DEADLINE_MS;
  const tps = e.tpsP50 ?? m.community.tps ?? 5;
  const ttft = e.ttftP50Ms ?? m.community.ttftMs ?? 10_000;
  return Math.round(Math.min(MAX_DEADLINE_MS, Math.max(DEADLINE_MS, 120_000 + 2 * (ttft + (maxTokens * 1000) / Math.max(0.1, tps)))));
}
